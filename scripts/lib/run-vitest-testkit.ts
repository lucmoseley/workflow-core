import cp, {
	type ExecFileSyncOptions,
	spawn as realSpawn,
} from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, vi } from "vitest";
import { main, type SpawnVitest } from "../run-vitest.js";
import { buildIsolatedEnv } from "./admission-testkit.ts";
import { readCurrentBootId, readProcStartOf } from "./arbiter-proc.js";
import type { LockRecord, ReadLock } from "./arbiter-records.js";
import {
	defineTemplate,
	initGitRepo,
	mkDirOutsideRepo,
	mkScratchDir,
} from "./git-fixture.ts";
import type { createIsolated } from "./isolated-worktree.js";
import { shellQuote } from "./sh-quote.mts";
import { stubLaunch } from "./suite-handoff-testkit.ts";
import { WHOLE_SLOT_BOUND } from "./whole-slot-bound-fixture.ts";

export type Expand = NonNullable<
	NonNullable<Parameters<typeof main>[1]>["expand"]
>;

export const CEILING_ENV = "WFC_SUITE_CEILING_MS";
export const PACKAGE_JSON = "package.json";

export const SHARED_FLAG = "--shared";
export const WHOLE = [SHARED_FLAG, "--full=coverage"];
export const FULL_FLAG = "--full";
export const EMPTY_SELECTION_FILTER = "wfc-empty-selection";

export const REPO_ROOT = path.resolve(__dirname, "..", "..");
// guess: well past a real child's few seconds, #2284
export const REAL_CHILD_TIMEOUT_MS = 20_000;

export const dirs: string[] = [];

export const renderFails = () => {
	throw new Error("render failed");
};

export const repoTemplate = defineTemplate((dir) => {
	for (const args of [
		["init", "-q"],
		["config", "user.email", "t@example.com"],
		["config", "user.name", "t"],
		["commit", "-q", "--allow-empty", "-m", "root"],
	])
		cp.execFileSync("git", args, { cwd: dir });
});

export function repo() {
	const dir = mkDirOutsideRepo("runvitest-");
	dirs.push(dir);
	return repoTemplate.instantiate(dir);
}

export function declaringCommands(
	dir: string,
	commands: Record<string, string>,
) {
	fs.mkdirSync(path.join(dir, ".claude"), { recursive: true });
	fs.writeFileSync(
		path.join(dir, ".claude/workflow-core.json"),
		JSON.stringify({ commands }),
	);
	for (const args of [
		["add", "-f", ".claude/workflow-core.json"],
		["commit", "-q", "-m", "commands"],
	])
		cp.spawnSync("git", args, { cwd: dir });
	return dir;
}

export const WHOLE_SLOT_TESTS = Array.from(
	{ length: WHOLE_SLOT_BOUND },
	(_, i) => `t/f${i}.test.ts`,
);

export function wholeRepo(dir = repo()) {
	fs.mkdirSync(path.join(dir, "t"));
	for (const file of WHOLE_SLOT_TESTS)
		fs.writeFileSync(path.join(dir, file), "");
	for (const args of [
		["add", "t"],
		["commit", "-q", "-m", "tests"],
	])
		cp.spawnSync("git", args, { cwd: dir });
	return dir;
}

export const readJsonl = (file: string) =>
	fs
		.readFileSync(file, "utf8")
		.split("\n")
		.filter(Boolean)
		.map((l) => JSON.parse(l));

export function qdir() {
	const d = mkScratchDir("queue-");
	dirs.push(d);
	return d;
}

interface FakeChildOptions {
	stdoutChunks?: string[];
	stderrChunks?: string[];
	code?: number | null;
	error?: Error;
	signal?: NodeJS.Signals;
}

export function sink() {
	const text: string[] = [];
	return { text, write: (s: string) => text.push(s) };
}

export function fakeChild({
	stdoutChunks = [],
	stderrChunks = [],
	code = 0,
	error,
	signal,
}: FakeChildOptions = {}) {
	const child = Object.assign(new EventEmitter(), {
		stdout: new PassThrough(),
		stderr: new PassThrough(),
		kill: () => true,
	});
	queueMicrotask(() => {
		if (error) child.emit("error", error);
		for (const c of stdoutChunks) child.stdout.write(c);
		for (const c of stderrChunks) child.stderr.write(c);
		child.stdout.end();
		child.stderr.end();
		if (signal) child.emit("exit", null, signal);
		child.emit("close", signal ? null : code);
	});
	return child;
}

export function parkedChild() {
	const signals: string[] = [];
	const stdout = new PassThrough();
	const stderr = new PassThrough();
	const child = Object.assign(new EventEmitter(), {
		stdout,
		stderr,
		signals,
		kill: (signal = "SIGTERM") => {
			signals.push(signal);
			stdout.end();
			stderr.end();
			child.emit("close", null);
			return true;
		},
	});
	return child;
}

type SpawnCall = Parameters<SpawnVitest>;

export function spawnReturning(opts: FakeChildOptions) {
	const calls: SpawnCall[] = [];
	const spawnFn: SpawnVitest = (...args) => {
		calls.push(args);
		return fakeChild(opts);
	};
	return { spawnFn, calls };
}

export function firstCall(calls: SpawnCall[]) {
	const call = calls[0];
	if (call === undefined) throw new Error("vitest was never spawned");
	const [, args, { env }] = call;
	return { args, env };
}

export const firstCallIfAny = (calls: SpawnCall[]) =>
	calls.length > 0 ? firstCall(calls) : { args: undefined, env: undefined };

export function fakeFs(base: typeof fs = fs) {
	const written: Record<string, Buffer[]> = {};
	const streams: EventEmitter[] = [];
	return {
		written,
		streams,
		mkdirSync: base.mkdirSync.bind(base),
		readdirSync: base.readdirSync.bind(base),
		statSync: base.statSync.bind(base),
		unlinkSync: base.unlinkSync.bind(base),
		createWriteStream: (file: string) => {
			const chunks: Buffer[] = [];
			written[file] = chunks;
			const emitter = Object.assign(new EventEmitter(), {
				write: (chunk: Buffer | string) => {
					chunks.push(Buffer.from(chunk));
					return true;
				},
				end: () => emitter.emit("close"),
			});
			streams.push(emitter);
			return emitter;
		},
	};
}

export const world = (
	before: { changed: string[]; selects: string[] },
	after: { changed: string[]; selects: string[] },
) => {
	let moved = false;
	const listed: string[][] = [];
	const fn = (file: string, args: string[]) => {
		const now = moved ? after : before;
		if (file === "git") {
			if (args[0] === "rev-parse") return moved ? "bbb\n" : "aaa\n";
			if (args[0] === "diff") return `${now.changed.join("\n")}\n`;
			return "";
		}
		listed.push(args);
		return `${now.selects.join("\n")}\n`;
	};
	return {
		fn,
		listed,
		move: () => {
			moved = true;
		},
	};
};

export const refillWorld = () => {
	let listed = 0;
	let moved = false;
	const fn = (_file: string, args: string[]) => {
		if (args[0] === "rev-parse") return moved ? "bbb\n" : "aaa\n";
		if (args[0] === "diff")
			return moved ? "docs/fixture-untested.md\n" : "docs/fixture-doc.md\n";
		if (args[0] !== "list") return "";
		listed += 1;
		return listed === 2 ? "\n" : "a.test.ts\n";
	};
	return {
		fn,
		move: () => {
			moved = true;
		},
	};
};

export const pushWorld = (ref = "origin/main") => {
	let pushed = false;
	const diffs: Record<string, string> = {
		staleBase: "docs/fixture-doc.md",
		pushedBase: "docs/fixture-untested.md",
	};
	const answers = new Map<string, (args: string[]) => string>([
		[
			"rev-parse",
			(args) =>
				args.includes(ref)
					? `${pushed ? "pushedTip" : "staleTip"}\n`
					: "head\n",
		],
		["merge-base", () => `${pushed ? "pushedBase" : "staleBase"}\n`],
		["diff", (args) => `${diffs[args.at(-1) ?? ""] ?? "scripts/lib/x.js"}\n`],
	]);
	const fn = (_file: string, args: string[]) => {
		const answer = answers.get(args[0] ?? "");
		if (answer) return answer(args);
		return args.includes("staleBase") ? "a.test.ts\n" : "\n";
	};
	return {
		fn,
		push: () => {
			pushed = true;
		},
	};
};

export async function underOuterLaunch<T>(
	launch: Record<string, unknown>,
	body: () => Promise<T>,
): Promise<T> {
	stubLaunch(launch);
	return await body();
}

export async function childEnv(
	argv: string[],
	extra: Record<string, unknown> = {},
) {
	const { spawnFn, calls } = spawnReturning({});
	const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
	const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
	try {
		await main(argv, {
			root: repo(),
			fs: fakeFs(),
			spawnFn,
			...extra,
		});
	} finally {
		stdout.mockRestore();
		stderr.mockRestore();
	}
	return firstCall(calls).env;
}

const listingOf = (lines: string[], failed: boolean, message: string) => {
	if (failed) throw new Error(message);
	return lines.length > 0 ? `${lines.join("\n")}\n` : "\n";
};

type Answer = (args: string[], opts: ExecFileSyncOptions) => string;

export const execAnswering =
	(answers: Record<string, Answer>) =>
	(file: string, args: string[], opts: ExecFileSyncOptions) => {
		const key =
			args[0] === "rev-parse" && args.includes("origin/main")
				? "origin/main"
				: (args[0] ?? "");
		const answer = Object.hasOwn(answers, key) ? answers[key] : undefined;
		if (answer) return answer(args, opts);
		return cp.execFileSync(file, args, opts);
	};

export function fakeExec({
	hasOrigin = false,
	mergeBase = "merge-base-sha",
	diff = [] as string[],
	list = [] as string[],
	failDiff = false,
	failList = false,
}) {
	return execAnswering({
		"origin/main": () => {
			if (!hasOrigin) throw new Error("unknown revision or path");
			return `${mergeBase}\n`;
		},
		"merge-base": () => `${mergeBase}\n`,
		diff: () => listingOf(diff, failDiff, "git diff failed"),
		list: () => listingOf(list, failList, "vitest list failed"),
	});
}

export const isolatedDir = (made: ReturnType<typeof createIsolated>) => {
	if (made.dir === null) throw new Error(made.error);
	return made.dir;
};

export const isolatedFlag = "--isolated";
const worktreeDir = path.join(".claude", "worktrees");

export const repoWithDepsTemplate = defineTemplate((dir) => {
	const hooks = path.join(dir, "no-hooks");
	fs.mkdirSync(hooks);
	const repoDir = path.join(dir, "repo");
	initGitRepo(repoDir, hooks);
	const bin = path.join(repoDir, "node_modules", ".bin");
	fs.mkdirSync(bin, { recursive: true });
	fs.writeFileSync(path.join(bin, "vitest"), "#!\n");
});

export function repoWithDeps() {
	const instance = mkScratchDir("runvitest-deps-");
	dirs.push(instance);
	repoWithDepsTemplate.instantiate(instance);
	return path.join(instance, "repo");
}

export function buildLedgerOf(
	written: string[] | null,
	locks: ReadLock[] = [],
) {
	return {
		readWritesBy: () => written,
		readLocks: () => locks,
		subjectPath: (p: string) => p,
	};
}

export const buildLiveLock = (
	lockPath: string,
	over: Partial<LockRecord> = {},
): LockRecord => ({
	path: lockPath,
	sessionId: "other",
	pid: process.pid,
	procStart: readProcStartOf(process.pid),
	bootId: readCurrentBootId(),
	claimedAt: new Date().toISOString(),
	claimId: "claim",
	blob: null,
	priorBlobs: [],
	preBlob: null,
	...over,
});

export const worktreeOf = (dir: string, pid: number) =>
	path.join(dir, worktreeDir, `isolated-${pid}`);

export const fullWithCause = `${FULL_FLAG}=coverage`;

export function npmRun(args: string[], baked = "") {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "runvitest-npm-"));
	dirs.push(dir);
	const ran = path.join(dir, "vitest-ran");
	const bin = path.join(dir, "fake-vitest.js");
	fs.writeFileSync(
		bin,
		`#!/usr/bin/env node\nrequire("node:fs").writeFileSync(${JSON.stringify(ran)}, "");\n`,
	);
	fs.chmodSync(bin, 0o755);
	fs.writeFileSync(
		path.join(dir, "package.json"),
		JSON.stringify({
			name: "fixture",
			scripts: {
				t: `node ${shellQuote(path.join(__dirname, "..", "run-vitest.js"))}${baked}`,
			},
		}),
	);
	const child = realSpawn("npm", ["run", "t", ...args], {
		cwd: dir,
		env: {
			...process.env,
			...buildIsolatedEnv(dir),
			CLAUDE_CONFIG_DIR: path.join(dir, "no-such-config"),
			WFC_RUN_VITEST_BIN: bin,
			CLAUDE_PROJECT_DIR: dir,
		},
		stdio: ["ignore", "pipe", "pipe"],
	});
	let stderr = "";
	child.stderr.on("data", (chunk: Buffer) => {
		stderr += chunk.toString();
	});
	child.stdout.resume();
	return new Promise<{ code: number | null; stderr: string; ran: boolean }>(
		(resolve) => {
			child.on("close", (code) =>
				resolve({ code, stderr, ran: fs.existsSync(ran) }),
			);
		},
	);
}

export function cleanEach() {
	beforeEach(() => {
		vi.stubEnv("CLAUDE_CODE_SESSION_ID", "");
	});

	afterEach(() => {
		for (const dir of dirs.splice(0))
			fs.rmSync(dir, { recursive: true, force: true });
	});
}
