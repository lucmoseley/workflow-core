// @vitest-environment node
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { writeLaunchAnswer } from "./lib/bg-launch-fake.ts";
import { buildBgBranch, writeClaudeStub } from "./lib/claude-stub.ts";
import { defineTemplate } from "./lib/git-fixture.ts";
import { writeReg } from "./lib/reg-fake.js";
import { shellQuote } from "./lib/sh-quote.mts";

const SCRIPT = path.resolve(__dirname, "start-session.sh");
const JOB_ID = "ab12cd34";

let tmp: string;
let main: string;
let calls: string;
let stubs: Record<string, string>;

const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

const stub = (name: string, body: string) => {
	const file = path.join(tmp, name);
	fs.writeFileSync(file, `#!/bin/bash\n${body}\n`);
	fs.chmodSync(file, 0o755);
	return file;
};

const claudeStub = (bgFault?: string, faultStatus = 0) =>
	writeClaudeStub(
		path.join(tmp, "claude"),
		[
			`{ pwd; printf '%s\\n' "$@"; echo; } >> ${shellQuote(calls)}`,
			buildBgBranch({
				...writeLaunchAnswer(tmp, JOB_ID, "idle"),
				onLaunch:
					bgFault === undefined
						? ""
						: `printf '%s\\n' ${shellQuote(bgFault)}; exit ${faultStatus}`,
			}),
		],
		7,
	);

const run = (args: string[], env: Record<string, string> = {}) =>
	spawnSync("bash", [SCRIPT, ...args], {
		cwd: main,
		encoding: "utf8",
		env: {
			...process.env,
			CLAUDE_PROJECT_DIR: main,
			WFC_NPM: stubs.npm,
			WFC_CLAUDE_BIN: stubs.claude,
			CLAUDE_INTEROP_REG: path.join(tmp, "no-reg"),
			...env,
		},
	});

const readCalls = () =>
	fs.existsSync(calls)
		? fs
				.readFileSync(calls, "utf8")
				.split("\n\n")
				.filter(Boolean)
				.map((call) => call.split("\n"))
		: [];

const worktree = (name: string) =>
	path.join(main, ".claude", "worktrees", name);

const template = defineTemplate((dir) => {
	const bare = path.join(dir, "origin.git");
	const clone = path.join(dir, "main");
	git(dir, "init", "-q", "--bare", "-b", "main", bare);
	git(dir, "clone", "-q", bare, clone);
	git(clone, "config", "user.email", "t@t");
	git(clone, "config", "user.name", "t");
	for (const [name, text] of Object.entries({
		".gitignore": "/node_modules\n.claude/worktrees/\n",
		"package.json": "{}\n",
		"package-lock.json": "lock\n",
	}))
		fs.writeFileSync(path.join(clone, name), text);
	git(clone, "add", "-A");
	git(clone, "commit", "-qm", "seed");
	git(clone, "push", "-q", "origin", "HEAD:main");
	fs.writeFileSync(path.join(clone, "landed.txt"), "x");
	git(clone, "add", "-A");
	git(clone, "commit", "-qm", "landed");
	git(clone, "push", "-q", "origin", "HEAD:main");
	git(clone, "reset", "-q", "--hard", "HEAD~1");
});

beforeEach(() => {
	tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "start-")));
	template.instantiate(tmp);
	main = path.join(tmp, "main");
	calls = path.join(tmp, "calls");
	stubs = {
		npm: stub("npm", "mkdir node_modules"),
		claude: claudeStub(),
	};
});

afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

it("starts a job in a worktree cut at origin/main, named for the session, and attaches to it", () => {
	const r = run(["brisk-otter", "--model", "opus"]);

	expect(r.status, r.stderr).toBe(7);
	const dir = worktree("brisk-otter");
	expect(readCalls()).toEqual([
		[
			dir,
			"--bg",
			"--agent",
			"claude",
			"--name",
			"brisk-otter",
			"--model",
			"opus",
		],
		[dir, "attach", JOB_ID],
	]);
	expect(git(dir, "rev-parse", "HEAD")).toBe(
		git(main, "rev-parse", "origin/main"),
	);
});

it("starts and attaches with none of the shell's root variables, so a daemon the launch starts cannot hand them on (#4595)", () => {
	const seen = path.join(tmp, "roots-seen");
	writeClaudeStub(
		stubs.claude,
		[
			`printf '%s|%s|%s\\n' "\${WFC_REPO_ROOT-unset}" "\${CLAUDE_PROJECT_DIR-unset}" "\${WFC_DISPATCH_ROOT-unset}" >> ${shellQuote(seen)}`,
			buildBgBranch(writeLaunchAnswer(tmp, JOB_ID, "idle")),
		],
		7,
	);
	const r = run(["brisk-otter"], {
		WFC_REPO_ROOT: main,
		WFC_DISPATCH_ROOT: main,
	});
	expect(r.status, r.stderr).toBe(7);
	expect(fs.readFileSync(seen, "utf8")).toBe(
		"unset|unset|unset\nunset|unset|unset\n",
	);
});

it("names the session hand-<UTC timestamp> where the first argument is a flag", () => {
	const r = run(["--model", "opus"]);

	expect(r.status, r.stderr).toBe(7);
	const [[cwd, ...argv]] = readCalls();
	const name = argv[4];
	expect(name).toMatch(/^hand-\d{8}-\d{6}$/);
	expect(cwd).toBe(worktree(name));
	expect(argv).toEqual([
		"--bg",
		"--agent",
		"claude",
		"--name",
		name,
		"--model",
		"opus",
	]);
});

it("exits 1 without starting claude when the cut refuses", () => {
	const r = run([".dotted"]);

	expect(r.status).toBe(1);
	expect(r.stderr).toMatch(/^session checkout: .*\.dotted/);
	expect(readCalls()).toEqual([]);
});

it("exits 1 naming the cut worktree when the launch fails, and attaches nothing", () => {
	stubs.claude = claudeStub("Workspace not trusted.", 1);

	const r = run(["brisk-otter"]);

	expect(r.status).toBe(1);
	expect(r.stderr).toContain(`failed in ${worktree("brisk-otter")}`);
	expect(r.stderr).toContain("Workspace not trusted.");
	expect(readCalls()).toHaveLength(1);
});

it("exits 1 pointing at the agents view when the launch prints no job id", () => {
	stubs.claude = claudeStub("backgrounded");

	const r = run(["brisk-otter"]);

	expect(r.status).toBe(1);
	expect(r.stderr).toContain("attach from `claude agents`");
	expect(readCalls()).toHaveLength(1);
});

it("exits 5 on a wedged interop bridge before cutting anything", () => {
	const r = run(["brisk-otter"], {
		CLAUDE_INTEROP_REG: writeReg(tmp, [30]),
		CLAUDE_INTEROP_PROBE_TIMEOUT: "1",
		CLAUDE_INTEROP_PROBE_ATTEMPTS: "1",
	});

	expect(r.status).toBe(5);
	expect(r.stderr).toContain("REFUSED: the WSL interop bridge is wedged");
	expect(r.stderr).toContain("wsl --shutdown");
	expect(fs.existsSync(worktree("brisk-otter"))).toBe(false);
	expect(readCalls()).toEqual([]);
});
