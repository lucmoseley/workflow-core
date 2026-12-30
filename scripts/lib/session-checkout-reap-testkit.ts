import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, vi } from "vitest";
import { defineTemplate, setIdentity } from "./git-fixture.ts";
import { runInProcess } from "./run-in-process.js";

const SCRIPT = path.resolve(__dirname, "..", "session-checkout.js");
export const HOUR = 60 * 60_000;
export const DAY = 24 * HOUR;

export let tmp: string;
export let main: string;
export let seat: string;
let npmStub: string;
let held: ReturnType<typeof spawn>[] = [];

export const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

export const commitIn = (cwd: string, name: string, message: string) => {
	fs.writeFileSync(path.join(cwd, name), message);
	git(cwd, "add", "-A");
	git(
		cwd,
		"-c",
		"user.email=t@t",
		"-c",
		"user.name=t",
		"commit",
		"-qm",
		message,
	);
};

export const GB = 2 ** 30;
const ROOMY_DISK = `${100 * GB}/${200 * GB}`;
export const run = (args: string[], env: Record<string, string> = {}) =>
	runInProcess(SCRIPT, args, {
		cwd: main,
		env: {
			...process.env,
			CLAUDE_PROJECT_DIR: main,
			CLAUDE_CONFIG_DIR: seat,
			WFC_NPM: npmStub,
			WFC_MODULES: "",
			CLAUDE_CODE_SESSION_ID: "",
			WFC_DISK_FREE: ROOMY_DISK,
			XDG_CACHE_HOME: path.join(tmp, "xdg-cache"),
			...env,
		},
	});

export const worktrees = () => path.join(main, ".claude", "worktrees");
export const worktree = (name: string) => path.join(worktrees(), name);
export const stores = () => path.join(worktrees(), ".dep-stores");

export const cut = (name: string, holder = "") => {
	const r = run(["cut", name], { CLAUDE_CODE_SESSION_ID: holder });
	expect(r.status, r.stderr).toBe(0);
	return worktree(name);
};

export const reap = (ahead = HOUR, ...flags: string[]) => {
	vi.setSystemTime(Date.now() + ahead);
	try {
		return run(["reap", ...flags]);
	} finally {
		vi.useRealTimers();
		vi.useFakeTimers({ toFake: ["Date"] });
	}
};

export const registered = () =>
	git(main, "worktree", "list", "--porcelain")
		.split("\n")
		.filter((l) => l.startsWith("worktree "))
		.map((l) => l.slice("worktree ".length));

export const recordJob = (
	id: string,
	cwd: string,
	state: string,
	updatedAt?: number,
) => {
	const dir = path.join(seat, "jobs", id);
	fs.mkdirSync(dir, { recursive: true });
	fs.writeFileSync(
		path.join(dir, "state.json"),
		JSON.stringify({
			sessionId: `${id}-session`,
			cwd,
			state,
			...(updatedAt === undefined
				? {}
				: { updatedAt: new Date(updatedAt).toISOString() }),
		}),
	);
};

export const reapedRecord = () =>
	path.join(
		git(main, "rev-parse", "--git-common-dir"),
		"wfc-reaped-worktrees.jsonl",
	);

export const holdProcess = (cwd: string, marker = "held") => {
	const child = spawn("sh", ["-c", "sleep 60", marker], {
		cwd,
		stdio: "ignore",
	});
	held.push(child);
	return child.pid as number;
};

const template = defineTemplate((dir) => {
	const bare = path.join(dir, "origin.git");
	const clone = path.join(dir, "main");
	git(dir, "init", "-q", "--bare", "-b", "main", bare);
	git(dir, "clone", "-q", bare, clone);
	setIdentity(clone);
	fs.writeFileSync(
		path.join(clone, ".gitignore"),
		"/node_modules\n.claude/worktrees/\n",
	);
	fs.writeFileSync(path.join(clone, "package.json"), "{}\n");
	commitIn(clone, "package-lock.json", "lock-1\n");
	git(clone, "push", "-q", "origin", "HEAD:main");
});

export function reapPerCase(): void {
	beforeEach(() => {
		vi.useFakeTimers({ toFake: ["Date"] });
		tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "reap-")));
		template.instantiate(tmp);
		main = path.join(tmp, "main");
		seat = path.join(tmp, "seat");
		npmStub = path.join(tmp, "npm");
		fs.mkdirSync(seat);
		fs.writeFileSync(
			npmStub,
			"#!/bin/sh\nmkdir node_modules && cp package-lock.json node_modules/lock\n",
		);
		fs.chmodSync(npmStub, 0o755);
	});

	afterEach(() => {
		vi.useRealTimers();
		for (const child of held) child.kill();
		held = [];
		if (fs.existsSync(tmp)) execFileSync("chmod", ["-R", "u+w", tmp]);
		fs.rmSync(tmp, { recursive: true, force: true });
	});
}

export const strandedOf = (stderr: string) =>
	stderr
		.split("\n")
		.filter((l) => l.startsWith("session checkout: stranded: "));

export const ticketStates = () => path.join(tmp, "ticket-states");
export const setTicket = (n: number, state = "CLOSED") =>
	fs.appendFileSync(ticketStates(), `${n} ${state}\n`);
export const reapWithTracker = (ahead: number, ...flags: string[]) => {
	const ghStub = path.join(tmp, "gh");
	fs.writeFileSync(
		ghStub,
		`#!/bin/sh\n[ "$1 $2" = "issue view" ] || exit 1\nawk -v n="$3" '$1 == n { print $2 }' ${ticketStates()}\n`,
	);
	fs.chmodSync(ghStub, 0o755);
	fs.mkdirSync(path.join(main, ".claude"), { recursive: true });
	fs.writeFileSync(
		path.join(main, ".claude", "workflow-core.json"),
		JSON.stringify({ tracker: "o/r" }),
	);
	vi.setSystemTime(Date.now() + ahead);
	try {
		return run(["reap", ...flags], { WFC_GH: ghStub });
	} finally {
		vi.useRealTimers();
		vi.useFakeTimers({ toFake: ["Date"] });
	}
};
export const commonDir = () =>
	git(main, "rev-parse", "--path-format=absolute", "--git-common-dir");

export let claudeStub: string;
export let attachLog: string;

export function reopenPerCase(): void {
	beforeEach(() => {
		claudeStub = path.join(tmp, "claude");
		attachLog = path.join(tmp, "attach.log");
		fs.writeFileSync(
			claudeStub,
			`#!/bin/sh\necho "$CLAUDE_CONFIG_DIR $*" >> ${attachLog}\nexit 3\n`,
		);
		fs.chmodSync(claudeStub, 0o755);
	});
}

export const reopen = (id: string) =>
	run(["reopen", id], { WFC_CLAUDE_BIN: claudeStub });
export const attached = () => fs.readFileSync(attachLog, "utf8").trim();
