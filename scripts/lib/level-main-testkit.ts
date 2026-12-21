import { type ChildProcess, execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, vi } from "vitest";
import { defineTemplate } from "./git-fixture.ts";
import { level } from "./level-main.js";
import { runInProcess } from "./run-in-process.js";
import { shellQuote } from "./sh-quote.mts";

const SCRIPT = path.resolve(__dirname, "..", "level-main.js");
const REPO = path.resolve(__dirname, "..", "..");
const MARKER_LIB = "scripts/lib/self-plugin-marker.sh";
const CANARY_FILES = [
	"scripts/self-plugin-canary.sh",
	"scripts/write-self-plugin-marker.sh",
	MARKER_LIB,
	"scripts/lib/marker-root.sh",
	"scripts/lib/guard-root.sh",
	"scripts/lib/guard-log.sh",
	"scripts/lib/script-path.sh",
];
export const HOUR = 3_600_000;

export interface LevelSandbox {
	tmp: string;
	main: string;
	worktree: string;
	lander: string;
	npmCalls: string;
	npmStub: string;
	sleeper: ChildProcess | null;
}

export const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

export const commitIn = (
	cwd: string,
	files: Record<string, string>,
	message: string,
) => {
	for (const [name, text] of Object.entries(files)) {
		fs.mkdirSync(path.dirname(path.join(cwd, name)), { recursive: true });
		fs.writeFileSync(path.join(cwd, name), text);
	}
	git(cwd, "add", "-A");
	git(cwd, "commit", "-qm", message);
	return git(cwd, "rev-parse", "HEAD");
};

export const pruneFailed = {
	status: "level" as const,
	head: "a".repeat(40),
	remoteError: { step: "prune" as const, text: "fatal: unreachable" },
	discarded: [],
	install: { installed: false },
};

const seeded = defineTemplate((root) => {
	const bare = path.join(root, "origin.git");
	const clone = path.join(root, "main");
	const landerClone = path.join(root, "lander");
	git(root, "init", "-q", "--bare", "-b", "main", bare);
	git(root, "clone", "-q", bare, clone);
	git(clone, "config", "user.email", "t@t");
	git(clone, "config", "user.name", "t");
	commitIn(
		clone,
		{
			".gitignore": "/node_modules\n",
			"package.json": "{}\n",
			"package-lock.json": "lock-1\n",
			"hook.js": "v1\n",
			"gone.js": "x\n",
			"staged.js": "x\n",
		},
		"seed",
	);
	git(clone, "push", "-q", "origin", "HEAD:main");
	git(
		clone,
		"worktree",
		"add",
		"-q",
		"--detach",
		path.join(root, "session"),
		"origin/main",
	);
	git(root, "clone", "-q", bare, landerClone);
	git(landerClone, "config", "user.email", "t@t");
	git(landerClone, "config", "user.name", "t");
});

export function freshLevelSandbox() {
	const sb: LevelSandbox = {
		tmp: "",
		main: "",
		worktree: "",
		lander: "",
		npmCalls: "",
		npmStub: "",
		sleeper: null,
	};

	const landOnMain = (files: Record<string, string>) => {
		const sha = commitIn(sb.lander, files, "lander-green");
		git(sb.lander, "push", "-q", "origin", "HEAD:main");
		return sha;
	};

	const installs = () =>
		fs.existsSync(sb.npmCalls)
			? fs.readFileSync(sb.npmCalls, "utf8").trim().split("\n")
			: [];

	const stubCi = (dir: string) =>
		execFileSync(sb.npmStub, ["ci"], { cwd: dir, stdio: "ignore" });

	const pass = (opts: Partial<Parameters<typeof level>[1]> = {}) =>
		level(sb.main, { install: stubCi, now: Date.now(), ...opts });

	const run = (cwd: string, ...args: string[]) =>
		runInProcess(SCRIPT, args, {
			cwd,
			env: { ...process.env, WFC_NPM: sb.npmStub },
		});

	const builtLock = () =>
		fs.readFileSync(path.join(sb.main, "node_modules", "lock"), "utf8");

	beforeEach(() => {
		sb.sleeper = null;
		sb.tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "level-")));
		seeded.instantiate(sb.tmp);
		sb.main = path.join(sb.tmp, "main");
		sb.worktree = path.join(sb.tmp, "session");
		sb.lander = path.join(sb.tmp, "lander");
		sb.npmCalls = path.join(sb.tmp, "npm-calls");
		sb.npmStub = path.join(sb.tmp, "npm");
		fs.writeFileSync(
			sb.npmStub,
			`#!/bin/sh\nmkdir node_modules && cp package-lock.json node_modules/lock && pwd >> ${shellQuote(sb.npmCalls)}\n`,
		);
		fs.chmodSync(sb.npmStub, 0o755);
		expect(pass().install.installed).toBe(true);
		fs.rmSync(sb.npmCalls, { force: true });
	});

	afterEach(() => {
		sb.sleeper?.kill();
		fs.rmSync(sb.tmp, { recursive: true, force: true });
	});

	return { sb, landOnMain, installs, pass, run, builtLock };
}

export function buildCanary(lv: ReturnType<typeof freshLevelSandbox>) {
	const { sb, landOnMain, pass } = lv;

	const writerLog = () => path.join(sb.tmp, "writer-runs");

	const seedCanary = () => {
		vi.stubEnv("CLAUDE_CONFIG_DIR", path.join(sb.tmp, "config"));
		const files: Record<string, string> = {};
		for (const f of CANARY_FILES)
			files[f] = fs.readFileSync(path.join(REPO, f), "utf8");
		const writer = "scripts/write-self-plugin-marker.sh";
		files[writer] = (files[writer] ?? "").replace(
			/exit 0\n$/,
			`echo "$CLAUDE_PROJECT_DIR" >> ${shellQuote(writerLog())}\nexit 0\n`,
		);
		landOnMain(files);
		expect(pass({ listSessions: () => ({ sessions: [] }) }).status).toBe(
			"forwarded",
		);
		return files;
	};

	const buildMovedMarkerFiles = (files: Record<string, string>) => ({
		[MARKER_LIB]: (files[MARKER_LIB] ?? "").replaceAll(
			".self-plugin-loaded-",
			".self-plugin-v2-",
		),
	});

	const hook = (script: string, sessionId: string) =>
		spawnSync("bash", [path.join(sb.main, "scripts", script)], {
			cwd: sb.worktree,
			input: JSON.stringify({ session_id: sessionId }),
			env: {
				...process.env,
				CLAUDE_CONFIG_DIR: path.join(sb.tmp, "config"),
				CLAUDE_PLUGIN_ROOT: path.join(sb.main, "self-plugin"),
				CLAUDE_PROJECT_DIR: sb.worktree,
			},
			encoding: "utf8",
		});

	const startSession = (sessionId: string) => {
		expect(hook("write-self-plugin-marker.sh", sessionId).status).toBe(0);
		fs.rmSync(writerLog(), { force: true });
	};

	const canaryPasses = (sessionId: string) =>
		hook("self-plugin-canary.sh", sessionId).status === 0;

	const live =
		(...ids: string[]) =>
		() => ({
			sessions: ids.map((sessionId) => ({ sessionId, cwd: sb.worktree })),
		});

	return {
		writerLog,
		seedCanary,
		buildMovedMarkerFiles,
		startSession,
		canaryPasses,
		live,
	};
}
