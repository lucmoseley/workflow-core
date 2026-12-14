import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, assert, beforeEach, vi } from "vitest";
import {
	type AgentsAnswer,
	buildAgentsBranch,
	buildListedRow,
} from "./agents-stop-fake.ts";
import type { BreakRecord, LockRecord } from "./arbiter-records.js";
import { caught } from "./caught.js";
import { writeClaudeStub } from "./claude-stub.ts";
import { readText } from "./file-read.js";
import { type RouteAnswer, stubGhRoutes, stubGhScript } from "./gh-stub.ts";
import {
	type BuildFn,
	cutWorktree,
	defineTemplate,
	identityRepoTemplate,
} from "./git-fixture.ts";
import { runInProcess } from "./run-in-process.js";
import { sleepSync } from "./sleep-sync.mts";

const requireLocal = createRequire(import.meta.url);

export const store: typeof import("./arbiter-store.js") =
	requireLocal("./arbiter-store.js");
export const proc: typeof import("./arbiter-proc.js") =
	requireLocal("./arbiter-proc.js");

export const breaks: typeof import("./arbiter-breaks.js") = requireLocal(
	"./arbiter-breaks.js",
);
export const content: typeof import("./arbiter-content.js") = requireLocal(
	"./arbiter-content.js",
);
export const core: typeof import("./arbiter-core.js") =
	requireLocal("./arbiter-core.js");
export const issueClaims: typeof import("./arbiter-issue-claims.js") =
	requireLocal("./arbiter-issue-claims.js");
export const ledger: typeof import("./arbiter-ledger.js") = requireLocal(
	"./arbiter-ledger.js",
);
export const lockFiles: typeof import("./arbiter-lock-files.js") = requireLocal(
	"./arbiter-lock-files.js",
);
export const locks: typeof import("./arbiter-locks.js") =
	requireLocal("./arbiter-locks.js");
export const records: typeof import("./arbiter-records.js") = requireLocal(
	"./arbiter-records.js",
);
export const markers: typeof import("./arbiter-markers.js") = requireLocal(
	"./arbiter-markers.js",
);
export const snapshots: typeof import("./arbiter-snapshots.js") = requireLocal(
	"./arbiter-snapshots.js",
);

export const SCRIPT = path.join(__dirname, "..", "session-arbiter.js");

export interface Sandbox {
	dir: string;
	home: string;
	repo: string;

	stateDir: () => string;
	errorLog: () => string;
}

const SIBLING_CONFIGS = [
	"WFC_CLAUDE_CONFIG_A",
	"WFC_CLAUDE_CONFIG_B",
	"WFC_CLAUDE_CONFIG_C",
];

const BELT = path.join(__dirname, "arbiter-belt");

function stubOracles(sb: Sandbox) {
	const dir = path.join(sb.dir, "stubs");
	fs.mkdirSync(dir, { recursive: true });

	vi.stubEnv("CLAUDE_CODE_SESSION_ID", "sandbox");

	for (const name of SIBLING_CONFIGS) vi.stubEnv(name, undefined);

	vi.stubEnv(
		"WFC_CLAUDE_BIN",
		writeClaudeStub(path.join(dir, "claude"), [
			buildAgentsBranch([
				buildListedRow({ sessionId: "sandbox" }, ["pid", "status"]),
			]),
		]),
	);
	vi.stubEnv(
		"WFC_GH",
		stubGhScript(
			dir,
			'#!/bin/sh\necho "arbiter sandbox: unstubbed gh call: $*" >&2\nexit 1\n',
		).gh,
	);

	vi.stubEnv("PATH", `${BELT}${path.delimiter}${process.env.PATH}`);
}

// guess, lucmoseley/mantahostels#2255
export const SANDBOX_RM_ATTEMPTS = 100;
export const SANDBOX_RM_DELAY_MS = 50;

export function removeSandbox(
	dir: string,
	{
		remove = (target) => fs.rmSync(target, { recursive: true, force: true }),
		sleep = sleepSync,
		attempts = SANDBOX_RM_ATTEMPTS,
		delayMs = SANDBOX_RM_DELAY_MS,
	}: {
		remove?: (target: string) => void;
		sleep?: (ms: number) => void;
		attempts?: number;
		delayMs?: number;
	} = {},
): void {
	for (let attempt = 1; ; attempt++) {
		try {
			remove(dir);
			return;
		} catch (err) {
			const code = caught(err).code;
			if (code !== "ENOTEMPTY" || attempt >= attempts) throw err;
			sleep(delayMs);
		}
	}
}

export const buildArbiterCli = (sb: Sandbox) => ({
	cli: (args: string[], env: Record<string, string> = {}) =>
		runInProcess(SCRIPT, args, {
			cwd: sb.repo,
			env: { ...process.env, ...env },
		}),
	readListing: (args: string[]) => arbiterOk(args, { cwd: sb.repo }),
	inRepo: (rel: string) => path.join(sb.repo, rel),
});

export const writeOracle = (
	bin: string,
	answer: AgentsAnswer | null,
	callLog?: string,
) => {
	fs.mkdirSync(path.dirname(bin), { recursive: true });
	return writeClaudeStub(bin, [buildAgentsBranch(answer, {}, callLog)]);
};

const arbiterOk = (
	args: string[],
	options: { cwd?: string; env?: NodeJS.ProcessEnv },
) => {
	const r = runInProcess(SCRIPT, args, options);
	if (r.status !== 0)
		throw new Error(
			`session-arbiter.js ${args.join(" ")} exited ${r.status}\n${r.stdout}${r.stderr}`,
		);
	return r.stdout;
};

export const recordLedgerHead = (tree: string, env: NodeJS.ProcessEnv) => {
	const head = execFileSync("git", ["rev-parse", "HEAD"], {
		cwd: tree,
		env,
		encoding: "utf8",
	}).trim();
	arbiterOk(["record-commit", head], { env });
};

export const readEndedPid = () =>
	execFileSync("sh", ["-c", "echo $$"], { encoding: "utf8" }).trim();

export function freshSandbox(setUp?: (sb: Sandbox) => void): Sandbox {
	const sb: Sandbox = {
		dir: "",
		home: "",
		repo: "",
		stateDir: () => store.stateDir(),
		errorLog: () => store.errorLog(),
	};
	beforeEach(() => {
		sb.dir = fs.mkdtempSync(path.join(os.tmpdir(), "arbiter-"));
		sb.home = path.join(sb.dir, "home", ".claude");
		sb.repo = path.join(sb.dir, "repo");
		fs.mkdirSync(path.join(sb.home, "sessions"), { recursive: true });
		fs.mkdirSync(path.join(sb.home, "jobs"), { recursive: true });
		fs.mkdirSync(path.join(sb.repo, "docs"), { recursive: true });
		vi.stubEnv("CLAUDE_CONFIG_DIR", sb.home);
		vi.stubEnv("CLAUDE_PROJECT_DIR", sb.repo);
		vi.stubEnv("WFC_REPO_ROOT", sb.repo);
		vi.stubEnv("WFC_DISPATCH_ROOT", sb.repo);
		stubOracles(sb);
		setUp?.(sb);
	});

	afterEach(() => removeSandbox(sb.dir));

	return sb;
}

export function registerSession(
	sb: Pick<Sandbox, "home" | "repo">,
	sessionId: string,
	pid: number,
	{ procStart, name }: { procStart?: string | null; name?: string } = {},
) {
	fs.writeFileSync(
		path.join(sb.home, "sessions", `${pid}.json`),
		JSON.stringify({
			pid,
			sessionId,
			procStart:
				procStart === undefined ? proc.readProcStartOf(pid) : procStart,
			status: "idle",
			cwd: sb.repo,
			...(name === undefined ? {} : { name }),
		}),
	);
}

export function storeAt(root: string) {
	vi.stubEnv("CLAUDE_PROJECT_DIR", root);
	vi.stubEnv("WFC_REPO_ROOT", root);
}

export function live(sb: Sandbox, sessionId: string, name?: string) {
	registerSession(sb, sessionId, process.pid, { name });
	return store.identify(sessionId);
}

export function finished(sb: Sandbox, sessionId: string) {
	registerSession(sb, sessionId, process.pid, { procStart: "999999999" });
}

export function fakeGh(sb: Sandbox, routes: Record<string, RouteAnswer>) {
	const { gh } = stubGhRoutes(sb.dir, routes, {
		log: path.join(sb.dir, "gh-calls"),
	});
	vi.stubEnv("WFC_GH", gh);
	return gh;
}

export function readGhCalls(sb: Sandbox): string[] {
	const read = readText(path.join(sb.dir, "gh-calls"));
	if (read.state === "unreadable") throw read.error;
	return read.state === "read" ? read.data.split("\n").filter(Boolean) : [];
}

export const readGhCallCount = (sb: Sandbox) => readGhCalls(sb).length;

const identifiedRepo = defineTemplate(identityRepoTemplate);

export function gitRepo(sb: Sandbox) {
	identifiedRepo.instantiate(sb.repo);
}

export function commitAll(sb: Pick<Sandbox, "repo">, message = "seed") {
	execFileSync("git", ["add", "-A"], { cwd: sb.repo });
	execFileSync(
		"git",
		["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", message],
		{ cwd: sb.repo },
	);
}

export const buildNoSessions = () => ({ ids: new Set<string>() });

export const DEAD = { pid: 999_999, procStart: "1" };

export const buildLiveHolder = () => ({
	pid: process.pid,
	procStart: proc.readProcStartOf(process.pid),
});

export function readListedLocks() {
	const listed = store.listLocks();
	assert(listed);
	return listed.map((l) => {
		assert(!l.unreadable);
		return l;
	});
}

export const readLockedPaths = () => readListedLocks().map((l) => l.path);

export function readListedClaims() {
	const listed = issueClaims.listIssueClaims();
	assert(listed);
	return listed.claims;
}

export const buildLockRecord = (
	fields: { path: string } & Partial<LockRecord>,
): LockRecord => ({
	sessionId: null,
	pid: null,
	procStart: null,
	claimedAt: new Date().toISOString(),
	claimId: crypto.randomUUID(),
	bootId: proc.readCurrentBootId(),
	blob: null,
	priorBlobs: [],
	preBlob: null,
	...fields,
});

export function readLockAt(file: string): LockRecord {
	const record = core.readRecord(file);
	assert(records.isLockRecord(record), `no lock record at ${file}`);
	return record;
}

export function readBreakAt(file: string): BreakRecord {
	const record = core.readRecord(file);
	assert(records.isBreakRecord(record), `no break record at ${file}`);
	return record;
}

export function putLock(rel: string, fields: object) {
	fs.mkdirSync(store.paths.locksDir(), { recursive: true });
	fs.writeFileSync(
		store.paths.lock(rel),
		JSON.stringify(buildLockRecord({ path: rel, ...fields })),
	);
}

export function acquireSeeing(
	rel: string,
	seen: LockRecord,
	me: Parameters<typeof store.acquire>[1],
) {
	const real = core.probeRecord;
	let stale = false;
	// #5628
	const read = vi
		.spyOn(core, "probeRecord")
		.mockImplementation((file, guard) => {
			if (file !== store.paths.lock(rel)) return real(file, guard);
			stale = true;
			return { state: "ok", record: seen };
		});
	try {
		const verdict = store.acquire(rel, me);
		if (!stale) throw new Error(`acquire never read the lock at ${rel}`);
		return verdict;
	} finally {
		read.mockRestore();
	}
}

export const buildDurableHolder = (sessionId: string) => ({
	sessionId,
	...buildLiveHolder(),
	durable: true,
});

export function sweepMarkers(names: string[], running = "running"): string[] {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "swept-markers-"));
	try {
		const home = path.join(dir, "home");
		const repo = path.join(dir, "repo");
		fs.mkdirSync(path.join(home, "sessions"), { recursive: true });
		registerSession({ home, repo }, running, process.pid);
		const markerDir = path.join(repo, ".claude", "tmp", "markers");
		fs.mkdirSync(markerDir, { recursive: true });
		const old = new Date(Date.now() - 25 * 60 * 60 * 1000);
		for (const name of names) {
			const file = path.join(markerDir, name);
			fs.writeFileSync(file, "");
			fs.utimesSync(file, old, old);
		}
		const env: NodeJS.ProcessEnv = {
			...process.env,
			CLAUDE_CONFIG_DIR: home,
			CLAUDE_PROJECT_DIR: repo,
			CLAUDE_CODE_SESSION_ID: "sandbox",
			WFC_CLAUDE_BIN: "/bin/false",
		};
		for (const name of SIBLING_CONFIGS) delete env[name];
		execFileSync(process.execPath, [SCRIPT, "prune-markers"], {
			env,
			stdio: "ignore",
		});
		return names.filter((name) => !fs.existsSync(path.join(markerDir, name)));
	} finally {
		removeSandbox(dir);
	}
}

export const seededRepoBuild =
	(
		files: Record<string, string>,
		{
			worktrees = [],
			message = "seed",
		}: { worktrees?: string[]; message?: string } = {},
	): BuildFn =>
	(dir) => {
		identityRepoTemplate(dir);
		for (const [rel, text] of Object.entries(files)) {
			fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
			fs.writeFileSync(path.join(dir, rel), text);
		}
		execFileSync("git", ["add", "-A"], { cwd: dir });
		execFileSync("git", ["commit", "-qm", message], { cwd: dir });
		for (const name of worktrees) cutWorktree(dir, name);
	};

export const seededRepo = (...args: Parameters<typeof seededRepoBuild>) =>
	defineTemplate(seededRepoBuild(...args));
