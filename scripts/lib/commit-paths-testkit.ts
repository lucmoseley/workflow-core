import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { expect } from "vitest";
import { freshSandbox, store } from "./arbiter-testkit.ts";
import { readRuns } from "./commit-runs-testkit.ts";
import { defineTemplate, initGitRepo } from "./git-fixture.ts";
import { runOnRealFds } from "./real-fd-run-testkit.ts";
import { runInProcess } from "./run-in-process.js";

const SCRIPT = path.resolve(__dirname, "..", "commit-paths.js");

const repoTemplate = defineTemplate((dir) => {
	const none = path.join(dir, ".git-no-hooks");
	fs.mkdirSync(none);
	initGitRepo(dir, none);
	fs.rmdirSync(none);
});
let hooks = "";
export const sb = freshSandbox((s) => {
	hooks = path.join(s.dir, "hooks");
	fs.mkdirSync(hooks);
	repoTemplate.instantiate(s.repo);
	execFileSync("git", ["config", "core.hooksPath", hooks], { cwd: s.repo });
	fs.mkdirSync(path.join(s.repo, ".git", "info"), { recursive: true });
	fs.writeFileSync(
		path.join(s.repo, ".git", "info", "exclude"),
		"/.claude/tmp/\n",
	);
});

export const hookPath = (name: string) => path.join(hooks, name);

export const git = (...args: string[]) =>
	execFileSync("git", args, { cwd: sb.repo, encoding: "utf8" });

export const write = (rel: string, text = `${rel}\n`) => {
	fs.mkdirSync(path.dirname(path.join(sb.repo, rel)), { recursive: true });
	fs.writeFileSync(path.join(sb.repo, rel), text);
};

export const run = (
	args: string[],
	{ cwd = sb.repo, stdin }: { cwd?: string; stdin?: string } = {},
) =>
	runInProcess(SCRIPT, args, {
		cwd,
		env: { ...process.env, CLAUDE_CONFIG_DIR: sb.home },
		stdin,
	});

export const runShowingHooks = (
	args: string[],
	{
		env = process.env,
		stderrTo,
	}: { env?: NodeJS.ProcessEnv; stderrTo?: string } = {},
) =>
	runOnRealFds(SCRIPT, args, {
		cwd: sb.repo,
		env: { ...env, CLAUDE_CONFIG_DIR: sb.home },
		stderrTo,
	});

export const USAGE_LINE = "\n\nusage: node scripts/commit-paths.js";
export const readIndex = () => git("ls-files", "--stage");
export const readHead = () => git("rev-parse", "HEAD").trim();
export const readCommitted = (ref = "HEAD") =>
	git("show", "--name-status", "--format=%s", ref).replace("\n\n", "\n").trim();

export const runWith = (args: string[], env: NodeJS.ProcessEnv) =>
	runInProcess(SCRIPT, args, {
		cwd: sb.repo,
		env: { ...env, CLAUDE_CONFIG_DIR: sb.home },
	});
export const readLastRun = () =>
	readRuns(store.paths.commitRunsDir())
		.filter((row) => row.kind === "commit-path")
		.at(-1);

export const gate = () => {
	const hook = hookPath("pre-commit");
	fs.writeFileSync(
		hook,
		'#!/bin/sh\nif [ -f gate-refuses ]; then echo "gate: fix the widget" >&2; exit 1; fi\n',
	);
	fs.chmodSync(hook, 0o755);
};

export const hookScript = (name: string, body: string) => {
	const hook = hookPath(name);
	fs.writeFileSync(hook, `#!/bin/sh\n${body}\n`);
	fs.chmodSync(hook, 0o755);
};

export const cutMine = () => {
	write("a.md", "mine\na\ntheirs\n");
	const diff = git("diff", "HEAD", "-U0", "--", "a.md");
	const mine = diff.slice(0, diff.lastIndexOf("@@ -1,0"));
	fs.writeFileSync(path.join(sb.dir, "mine.patch"), mine);
	return path.join(sb.dir, "mine.patch");
};
export const readBytes = (rel: string) =>
	fs.readFileSync(path.join(sb.repo, rel));
export const readPrivates = () =>
	fs
		.readdirSync(path.join(sb.repo, ".git"))
		.filter((f) => f.startsWith("commit-paths-"));

export const readLog = () =>
	JSON.stringify(readRuns(store.paths.commitRunsDir()));

export const printTree = (args: string[]) => {
	const before = [readIndex(), git("status", "--porcelain"), readLog()];
	const r = run(["--tree", ...args]);
	expect(r.stderr).toBe("");
	expect(r.status).toBe(0);
	expect([readIndex(), git("status", "--porcelain"), readLog()]).toEqual(
		before,
	);
	expect(readPrivates()).toEqual([]);
	return r.stdout.trim();
};
