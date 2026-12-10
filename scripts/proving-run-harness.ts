import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
	installGhServer,
	type RouteAnswer,
	stubGhRoutes,
	stubGhScript,
} from "./lib/gh-stub.ts";
import { spawnGitSync } from "./lib/git.js";
import { defineTemplate, identityRepoTemplate } from "./lib/git-fixture.ts";
import { shellQuote } from "./lib/sh-quote.mts";
import type { StubServer } from "./lib/stub-server-kit.ts";
import { Session } from "./proving-session-harness.ts";

const REPO_ROOT = path.resolve(__dirname, "..");

const arenaRepo = defineTemplate((dir) => {
	const repo = path.join(dir, "repo");
	fs.mkdirSync(repo);
	identityRepoTemplate(repo);
	const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
	// lucmoseley/mantahostels#100
	git("config", "core.hooksPath", path.join(dir, "no-hooks"));
	git("config", "branch.main.merge", "refs/heads/landing");
});

const ISSUE_HANDLER = `const fs = require("node:fs");
// The one reach outside the sandbox: the repo's atomic writer.
const { writeFileAtomic } = require(${JSON.stringify(path.join(REPO_ROOT, "scripts", "lib", "atomic-write.js"))});
const store = env.WFC_ISSUE_STUB_STORE;

const put = (text) => writeFileAtomic(store, text);

/* Counted only when an intrusion is configured. */
const cfg = env.WFC_ISSUE_STUB_INTRUDE;
let call = 0;
if (cfg) {
	const counter = store + ".calls";
	try { call = Number(fs.readFileSync(counter, "utf8")) || 0; } catch {}
	call += 1;
	fs.writeFileSync(counter, String(call));
}
/* After this call's own effect, so the writer sees the pre-intrusion state. */
const intrude = () => {
	if (cfg && call === JSON.parse(cfg).afterCall) put(JSON.parse(cfg).body);
};

if (argv[0] === "issue" && argv[1] === "view") {
	const seen = fs.readFileSync(store, "utf8");
	intrude();
	out(JSON.stringify({ body: seen }));
	exit(0);
}
if (argv[0] === "issue" && argv[1] === "edit") {
	put(fs.readFileSync(require("node:path").resolve(cwd, argv[argv.indexOf("--body-file") + 1]), "utf8"));
	intrude();
	exit(0);
}
err("gh stub: unsupported call: " + argv.join(" ") + "\\n");
exit(1);
`;

export const installIssueStub = () => installGhServer(ISSUE_HANDLER);

export class Arena {
	readonly dir: string;
	readonly repo: string;
	readonly home: string;

	constructor() {
		this.dir = fs.mkdtempSync(path.join(os.tmpdir(), "proving-run-"));
		this.repo = path.join(this.dir, "repo");
		this.home = path.join(this.dir, "home");
		arenaRepo.instantiate(this.dir);
		fs.mkdirSync(path.join(this.home, ".claude", "jobs"), { recursive: true });
		fs.mkdirSync(path.join(this.home, ".claude", "sessions"), {
			recursive: true,
		});
	}

	git(...args: string[]) {
		const r = spawnGitSync(args, { cwd: this.repo, encoding: "utf8" });
		if (r.error) throw r.error;
		if (r.status !== 0)
			throw new Error(`git ${args.join(" ")} exited ${r.status}: ${r.stderr}`);
		return String(r.stdout);
	}

	write(file: string, body: string) {
		const full = path.join(this.repo, file);
		fs.mkdirSync(path.dirname(full), { recursive: true });
		fs.writeFileSync(full, body);
	}

	read(file: string) {
		return fs.readFileSync(path.join(this.repo, file), "utf8");
	}

	commitAll(message: string) {
		this.git("add", "-A");
		this.git("commit", "-qm", message);
	}

	readonly extraEnv: Record<string, string> = {};

	ghStub(routes: Record<string, RouteAnswer>, { log }: { log?: string } = {}) {
		this.extraEnv.WFC_GH = stubGhRoutes(this.dir, routes, { log }).gh;
		return this;
	}

	private issueStore?: string;

	issueStub(
		server: StubServer,
		initialBody: string,
		viewDelayMs = 0,
		intrude?: { afterCall: number; body: string },
	) {
		if (intrude) {
			this.extraEnv.WFC_ISSUE_STUB_INTRUDE = JSON.stringify(intrude);
		}
		this.issueStore = path.join(this.dir, "issue-body.md");
		fs.writeFileSync(this.issueStore, initialBody);
		const stubDir = path.join(this.dir, "gh-issue-stub");
		fs.mkdirSync(stubDir, { recursive: true });
		const client = path.join(stubDir, "client");
		fs.writeFileSync(client, server.script, { mode: 0o755 });
		// #6273
		const pause = viewDelayMs
			? `if [ "$1 $2" = "issue view" ]; then
  seen=$(${shellQuote(client)} "$@") || exit
  sleep ${viewDelayMs / 1000}
  printf '%s' "$seen"
  exit 0
fi
`
			: "";
		this.extraEnv.WFC_GH = stubGhScript(
			stubDir,
			`#!/bin/sh\n${pause}exec ${shellQuote(client)} "$@"\n`,
		).gh;
		this.extraEnv.WFC_ISSUE_STUB_STORE = this.issueStore;
		return this;
	}

	readIssueBodyText() {
		if (!this.issueStore) throw new Error("no issueStub in this arena");
		return fs.readFileSync(this.issueStore, "utf8");
	}

	writeIssueBody(body: string) {
		if (!this.issueStore) throw new Error("no issueStub in this arena");
		fs.writeFileSync(this.issueStore, body);
	}

	readonly sessions: Session[] = [];

	session(id: string) {
		const s = new Session(this, id);
		this.sessions.push(s);
		return s;
	}

	freeByConvention(file: string) {
		return this.git("status", "--porcelain", "--", file).trim() === "";
	}

	destroy() {
		for (const s of this.sessions) s.killed();
		fs.rmSync(this.dir, { recursive: true, force: true });
	}
}
