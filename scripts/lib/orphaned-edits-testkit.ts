import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { vi } from "vitest";
import { buildAgentsBranch, buildListedRow } from "./agents-stop-fake.ts";
import { commitAll, freshSandbox } from "./arbiter-testkit.ts";
import { writeClaudeStub } from "./claude-stub.ts";
import { buildFiledLine } from "./filed-line.js";
import { spawnGitSync } from "./git.js";
import {
	defineTemplate,
	identityRepoTemplate,
	setCutOver,
} from "./git-fixture.ts";
import { runInProcessAsync } from "./run-in-process.js";

const SCRIPT = path.resolve(__dirname, "../check-orphaned-edits.js");
export const HOUR = 3_600_000;

const seededRepo = defineTemplate((dir) => {
	identityRepoTemplate(dir);
	fs.mkdirSync(path.join(dir, "docs"));
	fs.writeFileSync(path.join(dir, "a.txt"), "seed\n");
	fs.writeFileSync(path.join(dir, "docs", "b.md"), "seed\n");
	fs.writeFileSync(path.join(dir, "c.txt"), "seed\n");
	commitAll({ repo: dir });
	setCutOver(dir, false);
});

export let sb: ReturnType<typeof freshSandbox>;

export const orphanedEditsFixture = () => {
	sb = freshSandbox((fresh) => {
		fs.mkdirSync(path.join(fresh.dir, "bin"), { recursive: true });
		seededRepo.instantiate(fresh.repo);
		fakeClaude("bystander");
		fakeFiler();
	});
};

export function fakeClaude(...sessionIds: string[]) {
	const bin = writeClaudeStub(path.join(sb.dir, "bin", "claude"), [
		buildAgentsBranch(
			sessionIds.map((sessionId, i) =>
				buildListedRow({ pid: 100 + i, sessionId }),
			),
		),
	]);
	vi.stubEnv("WFC_CLAUDE_BIN", bin);
}

const filerLog = () => path.join(sb.dir, "filer-calls");

const FILED_STDOUT = [
	buildFiledLine(7, "https://github.com/o/r/issues/7"),
	"labels: orphaned-edit, origin:orphaned-edit-script",
	"Standalone: cross-cutting — written into the body.",
	"#7 is unassigned.",
].join("\n");

export function fakeFiler(code = 0, hint = "") {
	const bin = path.join(sb.dir, "bin", "filer.js");
	fs.writeFileSync(
		bin,
		`const fs = require("node:fs");
const body = fs.readFileSync(0, "utf8");
fs.appendFileSync(${JSON.stringify(filerLog())}, JSON.stringify({ argv: process.argv.slice(2), body }) + "\\n");
if (${code}) { console.error("gh: offline"); process.exit(${code}); }
if (${JSON.stringify(hint)} && !process.argv.includes("--distinct-from")) { console.error(${JSON.stringify(hint)}); process.exit(2); }
console.log(${JSON.stringify(FILED_STDOUT)});
`,
	);
	vi.stubEnv("WFC_ORPHAN_FILER", bin);
}

export const readFilings = (): { argv: string[]; body: string }[] =>
	fs.existsSync(filerLog())
		? fs
				.readFileSync(filerLog(), "utf8")
				.split("\n")
				.filter(Boolean)
				.map((l) => JSON.parse(l))
		: [];

export function dirty(rel: string, hours: number, content = "edited\n") {
	const file = path.join(sb.repo, rel);
	fs.writeFileSync(file, content);
	const at = new Date(Date.now() - hours * HOUR);
	fs.utimesSync(file, at, at);
}

export function landOnOrigin(...commits: Record<string, string>[]) {
	const data = (text: string) => `data ${Buffer.byteLength(text)}\n${text}\n`;
	const stream = commits.map(
		(files, i) =>
			`commit refs/remotes/origin/main\ncommitter t <t@t> now\n${data("landed")}${
				i === 0 ? "from HEAD^0\n" : ""
			}${Object.entries(files)
				.map(([rel, content]) => `M 100644 inline ${rel}\n${data(content)}`)
				.join("")}`,
	);
	const r = spawnGitSync(
		["fast-import", "--quiet", "--force", "--date-format=now"],
		{ cwd: sb.repo, input: stream.join(""), encoding: "utf8" },
	);
	if (r.status !== 0) throw new Error(`git fast-import: ${r.stderr}`);
}

export function loggedGit() {
	const log = path.join(sb.dir, "git-calls");
	const bin = path.join(sb.dir, "bin", "git-logged");
	fs.writeFileSync(
		bin,
		`#!/bin/sh\nprintf '%s\\n' "$*" >> ${JSON.stringify(log)}\nexec git "$@"\n`,
	);
	fs.chmodSync(bin, 0o755);
	const calls = () =>
		(fs.existsSync(log) ? fs.readFileSync(log, "utf8") : "")
			.split("\n")
			.filter(Boolean);
	return {
		env: { WFC_GIT: bin },
		calls,
		landedReads: () =>
			calls().filter((c) => /^(log --format= --raw|cat-file)/.test(c)),
		reset: () => fs.rmSync(log, { force: true }),
	};
}

export const run = async (
	args: string[] = [],
	notify = false,
	env: NodeJS.ProcessEnv = {},
	write = true,
) => {
	const argv = [
		...(notify ? ["--notify"] : []),
		...args,
		...(write ? ["--write"] : []),
	];
	const r = await runInProcessAsync(SCRIPT, argv, {
		env: {
			...process.env,
			...env,
			GITHUB_ACTIONS: "",
			WFC_ORACLE_CACHE: "0",
			CLAUDE_PROJECT_DIR: sb.repo,
		},
		cwd: sb.repo,
	});
	return { ...r, out: r.stdout + r.stderr };
};

export function worktreeOf(
	sessionId: string | null,
	hours: number,
	wt = path.join(sb.repo, ".claude", "worktrees", "w1"),
) {
	fs.mkdirSync(path.dirname(wt), { recursive: true });
	const r = spawnSync("git", ["worktree", "add", "-q", "--detach", wt], {
		cwd: sb.repo,
		encoding: "utf8",
	});
	if (r.status !== 0) throw new Error(r.stderr);
	if (sessionId) {
		const job = path.join(sb.home, "jobs", sessionId.slice(0, 8));
		fs.mkdirSync(job, { recursive: true });
		fs.writeFileSync(
			path.join(job, "state.json"),
			JSON.stringify({
				sessionId,
				name: "Worker one",
				cwd: wt,
				updatedAt: new Date().toISOString(),
			}),
		);
	}
	const file = path.join(wt, "a.txt");
	fs.writeFileSync(file, "worktree edit\n");
	const at = new Date(Date.now() - hours * HOUR);
	fs.utimesSync(file, at, at);
	return fs.realpathSync(wt);
}

export function dirtyIn(
	wt: string,
	rel: string,
	hours: number,
	content: string,
) {
	const file = path.join(wt, rel);
	fs.writeFileSync(file, content);
	const at = new Date(Date.now() - hours * HOUR);
	fs.utimesSync(file, at, at);
}
