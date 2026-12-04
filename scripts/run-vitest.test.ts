// @vitest-environment node

import cp, {
	type ExecFileSyncOptions,
	spawn as realSpawn,
} from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	onTestFinished,
	vi,
} from "vitest";
import { tmpRootWithMarkers, writeLoadavg } from "./lib/admission-testkit.ts";
import { readCurrentBootId, readProcStartOf } from "./lib/arbiter-proc.js";
import type { LockRecord, ReadLock } from "./lib/arbiter-records.js";
import {
	buildArbiterCli,
	freshSandbox,
	live as liveSession,
} from "./lib/arbiter-testkit.ts";
import {
	changedFlag,
	expandChanged,
	readCommittedEdges,
	readDefaultChangedBase,
} from "./lib/changed-selection.js";
import { REFUSAL_NAMED_MAX } from "./lib/dirty-tree.js";
import { stubGhScript } from "./lib/gh-stub.ts";
import {
	defineTemplate,
	initGitRepo,
	mkDirOutsideRepo,
	mkScratchDir,
} from "./lib/git-fixture.ts";
import {
	createIsolated,
	removeIsolated,
	sweepIsolated,
	unlinkArtefacts,
} from "./lib/isolated-worktree.js";
import { keptSpawn } from "./lib/kept-spawn.js";
import { isFullRunArgv, launchRoute } from "./lib/launch-route.js";
import { freshenManifest, renderDrift } from "./lib/manifest-freshen.js";
import { noop } from "./lib/noop.js";
import { attributeDirty } from "./lib/own-selection.js";
import type { PartAdmission } from "./lib/part-suite-peak.js";
import { present } from "./lib/present-testkit.ts";
import { writeEnviron } from "./lib/proc-fake.ts";
import { isDead } from "./lib/process-fixture.ts";
import { render as renderReadEdges } from "./lib/read-edges-render.js";
import { gitIn, gitTrimmedIn } from "./lib/repo-tree-testkit.ts";
import { runInProcess } from "./lib/run-in-process.js";
import { MEMORY_ENV } from "./lib/run-memory.js";
import type { ClaimResult } from "./lib/script-claim.js";
import { shellQuote } from "./lib/sh-quote.mts";
import {
	CEILING_CLOSE,
	CEILING_MS,
	DEADLINE_ENV,
	sweepAtStart,
} from "./lib/suite-ceiling.js";
import { launchEnv, readLaunch } from "./lib/suite-handoff.js";
import { stubLaunch } from "./lib/suite-handoff-testkit.ts";
import { SUITE_NOT_RUN_EXIT } from "./lib/suite-output.js";
import type { GateReads } from "./lib/suite-queue.js";
import { queueSeat } from "./lib/suite-queue.js";
import { TIMINGS_ENV } from "./lib/test-file-timings.js";
import { INFLIGHT_ENV } from "./lib/test-inflight.js";
import { dirPath } from "./lib/test-log.js";
import {
	EDGES_FILE,
	FAIL_STORE,
	FULL_CAUSES,
	isFullRun,
	markerFrom,
	readFailures,
	readMarkers,
	repoRoot,
} from "./lib/test-pass-marker.js";
import {
	drift,
	endOfRunTreeIdentity,
	readTreeSnapshot,
	START_MARK_ENV,
} from "./lib/tree-drift.js";
import { WHOLE_SLOT_BOUND } from "./lib/whole-slot-bound-fixture.ts";
import { main, type SpawnVitest } from "./run-vitest.js";

type Expand = NonNullable<NonNullable<Parameters<typeof main>[1]>["expand"]>;

const CEILING_ENV = "WFC_SUITE_CEILING_MS";
const PACKAGE_JSON = "package.json";

const SHARED_FLAG = "--shared";
const WHOLE = [SHARED_FLAG, "--full=coverage"];
const FULL_FLAG = "--full";
const EMPTY_SELECTION_FILTER = "wfc-empty-selection";

const REPO_ROOT = path.resolve(__dirname, "..");
// guess: well past a real child's few seconds, #2284
const REAL_CHILD_TIMEOUT_MS = 20_000;

// #6843
const buildQuietLoadEnv = (dir: string) => ({
	WFC_LOADAVG: writeLoadavg(dir, 0.5),
	WFC_LOAD_CEILING: "",
});

const dirs: string[] = [];

const renderFails = () => {
	throw new Error("render failed");
};

const repoTemplate = defineTemplate((dir) => {
	for (const args of [
		["init", "-q"],
		["config", "user.email", "t@example.com"],
		["config", "user.name", "t"],
		["commit", "-q", "--allow-empty", "-m", "root"],
	])
		cp.execFileSync("git", args, { cwd: dir });
});

function repo() {
	const dir = mkDirOutsideRepo("runvitest-");
	dirs.push(dir);
	return repoTemplate.instantiate(dir);
}

function declaringCommands(dir: string, commands: Record<string, string>) {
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

const WHOLE_SLOT_TESTS = Array.from(
	{ length: WHOLE_SLOT_BOUND },
	(_, i) => `t/f${i}.test.ts`,
);

function wholeRepo(dir = repo()) {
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

beforeEach(() => {
	vi.stubEnv("CLAUDE_CODE_SESSION_ID", "");
});

afterEach(() => {
	for (const dir of dirs.splice(0))
		fs.rmSync(dir, { recursive: true, force: true });
});

const readJsonl = (file: string) =>
	fs
		.readFileSync(file, "utf8")
		.split("\n")
		.filter(Boolean)
		.map((l) => JSON.parse(l));

function qdir() {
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

function sink() {
	const text: string[] = [];
	return { text, write: (s: string) => text.push(s) };
}

function fakeChild({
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

function parkedChild() {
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

function spawnReturning(opts: FakeChildOptions) {
	const calls: SpawnCall[] = [];
	const spawnFn: SpawnVitest = (...args) => {
		calls.push(args);
		return fakeChild(opts);
	};
	return { spawnFn, calls };
}

function firstCall(calls: SpawnCall[]) {
	const call = calls[0];
	if (call === undefined) throw new Error("vitest was never spawned");
	const [, args, { env }] = call;
	return { args, env };
}

const firstCallIfAny = (calls: SpawnCall[]) =>
	calls.length > 0 ? firstCall(calls) : { args: undefined, env: undefined };

function fakeFs(base: typeof fs = fs) {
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

describe("the exit code", () => {
	it("is the child's own", async () => {
		const { spawnFn } = spawnReturning({ code: 3 });
		const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
		try {
			await expect(
				main(WHOLE, { spawnFn, root: repo(), fs: fakeFs() }),
			).resolves.toBe(3);
		} finally {
			stdout.mockRestore();
		}
	});

	it("is 1 where the child was killed by a signal and has no code", async () => {
		const { spawnFn } = spawnReturning({ code: null });
		const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
		try {
			await expect(
				main(WHOLE, { spawnFn, root: repo(), fs: fakeFs() }),
			).resolves.toBe(1);
		} finally {
			stdout.mockRestore();
		}
	});

	it("is unchanged even where the log stream errors mid-run, after it opened fine, and names the error on stderr", async () => {
		const { spawnFn } = spawnReturning({
			stdoutChunks: ["line one\n"],
			code: 5,
		});
		const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
		const said = sink();
		const io = fakeFs();
		try {
			const result = main(WHOLE, {
				spawnFn,
				root: repo(),
				fs: io,
				err: said,
			});
			io.streams[0]?.emit("error", new Error("ENOSPC"));
			await expect(result).resolves.toBe(5);
			expect(stdout.mock.calls.map((c) => String(c[0])).join("")).not.toContain(
				"TEST LOG:",
			);
			expect(said.text.join("")).toContain("ENOSPC");
		} finally {
			stdout.mockRestore();
		}
	});

	it("is unchanged even where the log cannot be opened at all, and says so on stderr", async () => {
		const { spawnFn } = spawnReturning({ code: 0 });
		const brokenFs = {
			mkdirSync: () => {
				throw new Error("EACCES");
			},
			createWriteStream: () => {
				throw new Error("unreachable");
			},
			readdirSync: fs.readdirSync.bind(fs),
			statSync: fs.statSync.bind(fs),
			unlinkSync: fs.unlinkSync.bind(fs),
		};
		const said = sink();
		expect(
			await main(WHOLE, {
				spawnFn,
				root: repo(),
				fs: brokenFs,
				err: said,
			}),
		).toBe(0);
		expect(said.text.join("")).toContain("EACCES");
	});
});

describe("the tee", () => {
	it("forwards every stdout/stderr chunk to this process's own streams, unchanged", async () => {
		const { spawnFn } = spawnReturning({
			stdoutChunks: ["line one\n", "line two\n"],
			stderrChunks: ["oh no\n"],
			code: 1,
		});
		const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
		const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
		try {
			await main(WHOLE, { spawnFn, root: repo(), fs: fakeFs() });
			const said = stdout.mock.calls.map((c) => String(c[0])).join("");
			expect(said).toContain("line one\n");
			expect(said).toContain("line two\n");
			expect(stderr.mock.calls.map((c) => String(c[0])).join("")).toContain(
				"oh no\n",
			);
		} finally {
			stdout.mockRestore();
			stderr.mockRestore();
		}
	});

	it("writes the same bytes to the log file", async () => {
		const { spawnFn } = spawnReturning({
			stdoutChunks: ["FAIL src/thing.test.ts\n", "assertion diff here\n"],
			code: 1,
		});
		const io = fakeFs();
		const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
		try {
			await main(WHOLE, { spawnFn, root: repo(), fs: io });
		} finally {
			stdout.mockRestore();
		}
		const files = Object.keys(io.written);
		expect(files).toHaveLength(1);
		const content = Buffer.concat(io.written[files[0]]).toString();
		expect(content).toContain("FAIL src/thing.test.ts");
		expect(content).toContain("assertion diff here");
	});

	it("announces the log's path on stdout, so it is not write-only (mantahostels#1942's lesson)", async () => {
		const { spawnFn } = spawnReturning({ code: 0 });
		const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
		try {
			await main(WHOLE, { spawnFn, root: repo(), fs: fakeFs() });
			expect(stdout.mock.calls.map((c) => String(c[0])).join("")).toContain(
				"TEST LOG:",
			);
		} finally {
			stdout.mockRestore();
		}
	});

	it("announces no TEST LOG: on stdout where none was opened — the failure goes to stderr instead", async () => {
		const { spawnFn } = spawnReturning({ code: 0 });
		const brokenFs = {
			mkdirSync: () => {
				throw new Error("EACCES");
			},
			createWriteStream: () => {
				throw new Error("unreachable");
			},
			readdirSync: fs.readdirSync.bind(fs),
			statSync: fs.statSync.bind(fs),
			unlinkSync: fs.unlinkSync.bind(fs),
		};
		const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
		const said = sink();
		try {
			await main(WHOLE, {
				spawnFn,
				root: repo(),
				fs: brokenFs,
				err: said,
			});
			expect(stdout.mock.calls.map((c) => String(c[0])).join("")).not.toContain(
				"TEST LOG:",
			);
			expect(said.text.join("")).toContain("not written");
		} finally {
			stdout.mockRestore();
		}
	});
});

describe("what it hands vitest", () => {
	it("passes 'run' then the caller's own arguments", async () => {
		const { spawnFn, calls } = spawnReturning({ code: 0 });
		const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
		try {
			await main(["-t", "corpus"], {
				spawnFn,
				root: repo(),
				fs: fakeFs(),
			});
		} finally {
			stdout.mockRestore();
		}
		const { args } = firstCall(calls);
		expect(args).toEqual(["run", "-t", "corpus"]);
	});
});

describe("`--queue`, which waits for the suite-count cap (mantahostels#2024)", () => {
	const quiet = { write: () => true };

	const runCoded = async (argv: string[], extra: Record<string, unknown>) => {
		const { spawnFn, calls } = spawnReturning({ code: 0 });
		const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
		try {
			const code = await main(argv, {
				spawnFn,
				root: repo(),
				fs: fakeFs(),
				out: quiet,
				queueDir: qdir(),
				...extra,
			});
			return { calls, code };
		} finally {
			stdout.mockRestore();
		}
	};
	const run = async (argv: string[], extra: Record<string, unknown>) =>
		(await runCoded(argv, extra)).calls;

	it("consumes the flag rather than handing it to vitest", async () => {
		const calls = await run(["--queue", "-t", "corpus"], {
			gate: () => false,
		});
		const { args } = firstCall(calls);
		expect(args).toEqual(["run", "-t", "corpus"]);
	});

	it("does not wait at all when the gate is already open", async () => {
		const sleepFn = vi.fn(() => Promise.resolve());
		await run(["--queue", ...WHOLE], { gate: () => false, sleepFn });
		expect(sleepFn).not.toHaveBeenCalled();
	});

	it("polls until the gate opens, then runs", async () => {
		let closed = 3;
		const sleepFn = vi.fn(() => Promise.resolve());
		const calls = await run(["--queue", ...WHOLE], {
			gate: () => closed-- > 0,
			sleepFn,
		});
		expect(sleepFn).toHaveBeenCalledTimes(3);
		expect(calls).toHaveLength(1);
	});

	it("refuses a whole suite, spawning nothing, once the timeout is reached on the count cap", async () => {
		const queueLog = path.join(qdir(), "exits.jsonl");
		const said: string[] = [];
		const calls = await run(["--queue", ...WHOLE], {
			root: wholeRepo(),
			gate: () => ({ limb: "count" }),
			sleepFn: () => Promise.resolve(),
			timeoutMs: -1,
			out: { write: (s: string) => said.push(s) },
			queueLog,
		});
		expect(calls).toHaveLength(0);
		expect(readJsonl(queueLog)).toMatchObject([
			{ reason: "refused", limb: "count" },
		]);
		expect(said.join("")).toMatch(/wait bound — refused, not run/);
	});

	it("puts on its exit line the older part-suites its turn passed (#3115)", async () => {
		const queueDir = qdir();
		const queueLog = path.join(queueDir, "exits.jsonl");
		fs.writeFileSync(
			path.join(queueDir, "wfc-suite-queue-1.json"),
			JSON.stringify({
				pid: 1,
				at: Date.now() - 1000,
				part: true,
				memoryHeld: true,
			}),
		);
		const calls = await run(["--queue", SHARED_FLAG, "scripts/a.test.ts"], {
			gate: () => false,
			alive: () => true,
			queueDir,
			queueLog,
		});
		expect(calls).toHaveLength(1);
		expect(readJsonl(queueLog)).toMatchObject([
			{ reason: "opened", passed: 1 },
		]);
	});

	it("runs a part-suite anyway once the timeout is reached on the count cap", async () => {
		const calls = await run(["--queue", SHARED_FLAG, "scripts/a.test.ts"], {
			gate: () => ({ limb: "count" }),
			sleepFn: () => Promise.resolve(),
			timeoutMs: -1,
		});
		expect(calls).toHaveLength(1);
	});

	it("refuses, spawning nothing and leaving the queue, once the timeout is reached on the memory rung", async () => {
		const queueDir = qdir();
		const queueLog = path.join(queueDir, "exits.jsonl");
		const said: string[] = [];
		const { spawnFn, calls } = spawnReturning({ code: 0 });
		const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
		let code: number;
		try {
			code = await main(["--queue", ...WHOLE], {
				spawnFn,
				root: repo(),
				fs: fakeFs(),
				out: { write: (s: string) => said.push(s) },
				queueDir,
				queueLog,
				gate: () => ({ limb: "memory", mb: 900, rungMb: 3250 }),
				sleepFn: () => Promise.resolve(),
				timeoutMs: -1,
			});
		} finally {
			stdout.mockRestore();
		}
		expect(calls).toHaveLength(0);
		expect(code).toBe(SUITE_NOT_RUN_EXIT);
		expect(
			fs.readdirSync(queueDir).filter((f) => f.startsWith("wfc-suite-queue-")),
		).toEqual([]);
		expect(readJsonl(queueLog)).toMatchObject([
			{ reason: "refused", limb: "memory" },
		]);
		expect(said.join("")).toMatch(/gate still denies on memory/);
	});

	it("re-reads the load after the gate opens, and spawns nothing on a refusal (#834)", async () => {
		const order: string[] = [];
		let closed = 1;
		const { calls, code } = await runCoded(["--queue", ...WHOLE], {
			gate: () => {
				order.push("gate");
				return closed-- > 0;
			},
			sleepFn: () => Promise.resolve(),
			loadHold: () => {
				order.push("load");
				return Promise.resolve(false);
			},
		});
		expect(order).toEqual(["gate", "gate", "load"]);
		expect(calls).toHaveLength(0);
		expect(code).toBe(SUITE_NOT_RUN_EXIT);
	});

	it("reads the gate again after the load hold, before it runs (#2622)", async () => {
		const order: string[] = [];
		const calls = await run(["--queue", ...WHOLE], {
			gate: () => {
				order.push("gate");
				return false;
			},
			loadHold: () => {
				order.push("load");
				return Promise.resolve(true);
			},
		});
		expect(order).toEqual(["gate", "load", "gate"]);
		expect(calls).toHaveLength(1);
	});

	it("runs once the re-read admits", async () => {
		const calls = await run(["--queue", ...WHOLE], {
			gate: () => false,
			loadHold: () => Promise.resolve(true),
		});
		expect(calls).toHaveLength(1);
	});

	describe("inside a `queue-run.js --seat` seat (#2918)", () => {
		const seated = (extra: Record<string, unknown>) => {
			const queueDir = qdir();
			const held = queueSeat({
				queue: { queueDir, pid: 20 },
				join: { weight: { resolvedFiles: 1, wholeSlot: false } },
			});
			held.spawned();
			const seat = held.ticket;
			return {
				queueDir,
				queueLog: path.join(queueDir, "exits.jsonl"),
				env: { WFC_SUITE_SEAT: seat },
				alive: () => true,
				parentOf: (pid: number) => (pid === process.pid ? 20 : 1),
				...extra,
			};
		};
		const readQueueMarkers = (dir: string) =>
			fs.readdirSync(dir).filter((f) => f.startsWith("wfc-suite-queue-"));

		it("runs a part-suite past the count cap, its marker gone and no exit line written", async () => {
			const o = seated({ gate: () => ({ limb: "count" }) });
			const calls = await run(["--queue", SHARED_FLAG, "scripts/a.test.ts"], o);
			expect(calls).toHaveLength(1);
			expect(readQueueMarkers(o.queueDir)).toEqual(["wfc-suite-queue-20.json"]);
			expect(fs.existsSync(o.queueLog)).toBe(false);
		});

		it("stamps its marker admitted before it spawns", async () => {
			const o = seated({ gate: () => false });
			let stamped: unknown;
			const { spawnFn, calls } = spawnReturning({ code: 0 });
			const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
			try {
				await main(["--queue", SHARED_FLAG, "scripts/a.test.ts"], {
					spawnFn: (...args: Parameters<typeof spawnFn>) => {
						stamped = JSON.parse(
							fs.readFileSync(
								path.join(o.queueDir, `wfc-suite-queue-${process.pid}.json`),
								"utf8",
							),
						);
						return spawnFn(...args);
					},
					root: repo(),
					fs: fakeFs(),
					out: quiet,
					...o,
				});
			} finally {
				stdout.mockRestore();
			}
			expect(calls).toHaveLength(1);
			expect(stamped).toMatchObject({ admitted: true, part: true });
		});

		it("logs a wait the memory rung held, as kind `seat` (#2911)", async () => {
			let held = 2;
			let now = 0;
			const o = seated({
				gate: () =>
					held-- > 0 ? { limb: "memory", mb: 900, rungMb: 3250 } : false,
				sleepFn: () => {
					now += 10_000;
					return Promise.resolve();
				},
				monoClock: () => now,
			});
			const calls = await run(["--queue", SHARED_FLAG, "scripts/a.test.ts"], o);
			expect(calls).toHaveLength(1);
			expect(readJsonl(o.queueLog)).toMatchObject([
				{ reason: "opened", kind: "seat", waitS: 20 },
			]);
		});

		it("stamps its marker memoryHeld while the rung holds it (#3058)", async () => {
			let held = 1;
			const readOwnMarker = () =>
				JSON.parse(
					fs.readFileSync(
						path.join(o.queueDir, `wfc-suite-queue-${process.pid}.json`),
						"utf8",
					),
				);
			const stamps: unknown[] = [];
			const o = seated({
				gate: () =>
					held-- > 0 ? { limb: "memory", mb: 900, rungMb: 3250 } : false,
				sleepFn: () => {
					stamps.push(readOwnMarker().memoryHeld);
					return Promise.resolve();
				},
			});
			const calls = await run(["--queue", SHARED_FLAG, "scripts/a.test.ts"], o);
			expect(calls).toHaveLength(1);
			expect(stamps).toEqual([true]);
		});

		it("still waits on the memory rung, and refuses at the bound", async () => {
			const said: string[] = [];
			const o = seated({
				gate: () => ({ limb: "memory", mb: 900, rungMb: 3250 }),
				sleepFn: () => Promise.resolve(),
				timeoutMs: -1,
				out: { write: (s: string) => said.push(s) },
			});
			const { calls, code } = await runCoded(
				["--queue", SHARED_FLAG, "scripts/a.test.ts"],
				o,
			);
			expect(calls).toHaveLength(0);
			expect(code).toBe(SUITE_NOT_RUN_EXIT);
			expect(said.join("")).toMatch(/gate still denies on memory/);
			expect(readQueueMarkers(o.queueDir)).toEqual(["wfc-suite-queue-20.json"]);
			expect(readJsonl(o.queueLog)).toMatchObject([
				{ reason: "refused", kind: "seat", limb: "memory" },
			]);
		});

		const beside = (at: number) => {
			const queueDir = path.join(qdir(), "wfc-suite-queue");
			fs.mkdirSync(queueDir);
			const o = seated({ queueDir, gate: () => false });
			const tsc = queueSeat({
				queue: {
					queueDir: path.join(path.dirname(queueDir), "wfc-tsc-queue"),
					pid: 22,
					clock: () => at,
					alive: () => true,
				},
			});
			tsc.stamps.onClimbStamp(true);
			const readSeat = () =>
				JSON.parse(fs.readFileSync(o.env.WFC_SUITE_SEAT, "utf8"));
			return { o, tsc, readSeat };
		};

		it("waits while an older `tsc` the climb holds is stamped, yielding its charge, and runs once it spawns (#4766)", async () => {
			const { o, tsc, readSeat } = beside(0);
			const yielding: unknown[] = [];
			try {
				const calls = await run(["--queue", SHARED_FLAG, "scripts/a.test.ts"], {
					...o,
					sleepFn: () => {
						yielding.push(readSeat().yielding);
						tsc.spawned();
						return Promise.resolve();
					},
				});
				expect(yielding).toEqual([true]);
				expect(calls).toHaveLength(1);
				expect(readSeat().yielding).toBe(undefined);
				expect(readJsonl(o.queueLog)).toMatchObject([
					{ reason: "opened", kind: "seat" },
				]);
			} finally {
				tsc.leave();
			}
		});

		it("never waits on a `tsc` that joined after its run (#4766)", async () => {
			const { o, tsc } = beside(Date.now() + 60_000);
			let slept = false;
			try {
				const calls = await run(["--queue", SHARED_FLAG, "scripts/a.test.ts"], {
					...o,
					sleepFn: () => {
						slept = true;
						return Promise.resolve();
					},
				});
				expect(slept).toBe(false);
				expect(calls).toHaveLength(1);
			} finally {
				tsc.leave();
			}
		});

		it("queues a whole suite as any other, the seat being part", async () => {
			const o = seated({ root: wholeRepo(), gate: () => false });
			const calls = await run(["--queue", ...WHOLE], o);
			expect(calls).toHaveLength(1);
			expect(readJsonl(o.queueLog)).toMatchObject([{ reason: "opened" }]);
		});
	});

	describe("the exit log, one line per queue exit (#1215)", () => {
		const logIn = () => path.join(qdir(), "exits.jsonl");

		it("logs an open gate with its wait, kind and session", async () => {
			const queueLog = logIn();
			let closed = 2;
			await run(["--queue", ...WHOLE], {
				gate: () => closed-- > 0,
				sleepFn: () => Promise.resolve(),
				queueLog,
				sessionId: "sess-open",
			});
			const [line, ...more] = readJsonl(queueLog);
			expect(more).toEqual([]);
			expect(line).toMatchObject({
				reason: "opened",
				kind: "full",
				session: "sess-open",
				empty: false,
				pid: process.pid,
			});
			expect(line.waitS).toBe(0);
			expect(Number.isNaN(Date.parse(line.at))).toBe(false);
		});

		it("logs a part-suite's timeout that ran anyway, naming the count limb", async () => {
			const queueLog = logIn();
			await run(["--queue", SHARED_FLAG, "scripts/a.test.ts"], {
				gate: () => ({ limb: "count" }),
				sleepFn: () => Promise.resolve(),
				timeoutMs: -1,
				queueLog,
			});
			expect(readJsonl(queueLog)).toMatchObject([
				{ reason: "timeout", limb: "count", session: null, empty: false },
			]);
		});

		it("names the launch's kind", async () => {
			const queueLog = logIn();
			await run(["--queue", "-t", "corpus"], { gate: () => false, queueLog });
			expect(readJsonl(queueLog).map((l) => l.kind)).toEqual(["named"]);
		});

		it("never costs the run when the log cannot be written", async () => {
			const queueLog = path.join(qdir(), "missing", "exits.jsonl");
			const said: string[] = [];
			const calls = await run(["--queue", ...WHOLE], {
				gate: () => false,
				queueLog,
				err: { write: (line: string) => said.push(line) },
			});
			expect(calls).toHaveLength(1);
			expect(fs.existsSync(queueLog)).toBe(false);
			expect(said.join("")).toMatch(/this exit was not logged/);
		});
	});
});

describe("the queue's ordering, so waiters do not stampede (mantahostels#2024)", () => {
	it("holds its place until the run finishes", async () => {
		const queueDir = qdir();
		const { spawnFn: inner } = spawnReturning({ code: 0 });
		const atSpawn: number[] = [];
		const spawnFn = ((...args: unknown[]) => {
			atSpawn.push(fs.readdirSync(queueDir).length);
			return (inner as (...a: unknown[]) => unknown)(...args);
		}) as typeof inner;
		const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
		try {
			await main(["--queue", ...WHOLE], {
				spawnFn,
				root: repo(),
				fs: fakeFs(),
				out: { write: () => true },
				queueDir,
				pid: 11,
				clock: () => 100,
				gate: () => null,
			});
		} finally {
			stdout.mockRestore();
		}
		expect(atSpawn).toEqual([1]);
		expect(fs.readdirSync(queueDir)).toEqual([]);
	});
});

describe("a waiter that is KILLED, not resolved (mantahostels#2034)", {
	timeout: REAL_CHILD_TIMEOUT_MS,
}, () => {
	it("logs its exit when it is SIGTERMed mid-wait", async () => {
		const queueDir = fs.mkdtempSync(path.join(os.tmpdir(), "killq-"));
		dirs.push(queueDir);
		const queueLog = path.join(queueDir, "exits.jsonl");
		const waiter = `
			const { main } = require(${JSON.stringify(path.resolve("scripts/run-vitest.js"))});
			let told = false;
			main(["--queue", "--full=coverage"], {
				queueDir: ${JSON.stringify(queueDir)},
				queueLog: ${JSON.stringify(queueLog)},
				out: { write: () => true },
				gate: () => {
					if (!told) process.stdout.write("waiting\\n");
					told = true;
					return true;
				},
				sleepFn: () => new Promise((r) => setTimeout(r, 50)),
			});
		`;
		const child = await new Promise<import("node:child_process").ChildProcess>(
			(resolve) => {
				const c = realSpawn(process.execPath, ["-e", waiter], {
					stdio: ["ignore", "pipe", "inherit"],
					env: { ...process.env, CLAUDE_CODE_SESSION_ID: "sess-kill" },
				});
				c.stdout?.on("data", () => resolve(c));
			},
		);
		const code = await new Promise<number | null>((resolve) => {
			child.on("exit", (c) => resolve(c));
			child.kill("SIGTERM");
		});

		expect(code).toBe(143);
		expect(
			fs.readdirSync(queueDir).filter((f) => f.startsWith("wfc-suite-queue-")),
		).toEqual([]);
		expect(readJsonl(queueLog)).toMatchObject([
			{
				reason: "killed",
				signal: "SIGTERM",
				kind: "full",
				session: "sess-kill",
				empty: false,
				pid: child.pid,
			},
		]);
	});
});

describe("a real subprocess, piped and read slowly", {
	timeout: REAL_CHILD_TIMEOUT_MS,
}, () => {
	it("delivers every byte before the process exits, even where the reader lags behind", async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "runvitest-real-"));
		dirs.push(dir);
		const bin = path.join(dir, "fake-vitest.js");
		const body = Array.from({ length: 4000 }, (_, i) =>
			`line ${i}`.padEnd(120, "x"),
		).join("\n");
		fs.writeFileSync(
			bin,
			[
				"#!/usr/bin/env node",
				`process.stdout.write(${JSON.stringify(`${body}\n`)});`,
				'process.stdout.write("MARKER_END_OF_OUTPUT\\n");',
				"process.exitCode = 7;",
				"",
			].join("\n"),
		);
		fs.chmodSync(bin, 0o755);

		const child = realSpawn(
			process.execPath,
			[path.join(__dirname, "run-vitest.js"), ...WHOLE],
			{
				env: {
					...process.env,
					WFC_RUN_VITEST_BIN: bin,
					CLAUDE_PROJECT_DIR: dir,
					...buildQuietLoadEnv(dir),
				},
				stdio: ["ignore", "pipe", "ignore"],
			},
		);

		const closed = new Promise<number | null>((resolve) => {
			child.on("close", resolve);
		});

		let received = "";
		child.stdout.on("data", (chunk: Buffer) => {
			received += chunk.toString();
		});
		child.stdout.pause();
		await new Promise((r) => setTimeout(r, 300));
		child.stdout.resume();

		const code = await closed;
		await new Promise((r) => setImmediate(r));

		expect(code).toBe(7);
		expect(received).toContain("MARKER_END_OF_OUTPUT");
		expect(received).toContain("TEST LOG:");
		expect(
			fs.readdirSync(dirPath(dir)).filter((n) => n.endsWith(".log")),
		).toHaveLength(1);
		const liveStore = fs.existsSync(dirPath(REPO_ROOT))
			? fs.readdirSync(dirPath(REPO_ROOT))
			: [];
		expect(
			liveStore.filter((n) => n.endsWith(`-${child.pid}.log`)),
		).toHaveLength(0);
	});
});

describe("the runner's own reap, on its entry (#6263)", {
	timeout: REAL_CHILD_TIMEOUT_MS,
}, () => {
	function launch(args: string[]) {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "runvitest-reap-"));
		dirs.push(dir);
		const bin = path.join(dir, "fake-vitest.js");
		fs.writeFileSync(bin, "#!/usr/bin/env node\n");
		fs.chmodSync(bin, 0o755);
		const meminfo = path.join(dir, "meminfo");
		fs.writeFileSync(meminfo, "MemAvailable: 1024 kB\n");
		const count = path.join(dir, "reaps");
		const reaper = path.join(dir, "reap.js");
		fs.writeFileSync(
			reaper,
			`require("node:fs").appendFileSync(${JSON.stringify(count)}, "x");\n`,
		);
		const r = keptSpawn("boundary").spawnSync(
			process.execPath,
			[path.join(__dirname, "run-vitest.js"), ...args],
			{
				env: {
					...process.env,
					WFC_RUN_VITEST_BIN: bin,
					WFC_MEMINFO: meminfo,
					WFC_REAP_SCRIPT: reaper,
					CLAUDE_PROJECT_DIR: dir,
					...buildQuietLoadEnv(dir),
				},
				encoding: "utf8",
			},
		);
		return {
			reaps: fs.existsSync(count) ? fs.readFileSync(count, "utf8").length : 0,
			stderr: r.stderr,
		};
	}

	it("reaps once before a full run launched as the bare runner", () => {
		const r = launch(WHOLE);
		expect(r.reaps).toBe(1);
		expect(r.stderr).toContain("suite reap: 1 MB available, under");
	});

	it("reaps nothing where an argv refusal stops the launch", () => {
		expect(launch([...WHOLE, "--no-cache"]).reaps).toBe(0);
	});
});

describe("a runner flag npm swallowed, launched through `npm run` (#2284)", {
	timeout: REAL_CHILD_TIMEOUT_MS,
}, () => {
	function npmRun(args: string[], baked = "") {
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
					t: `node ${shellQuote(path.join(__dirname, "run-vitest.js"))}${baked}`,
				},
			}),
		);
		const child = realSpawn("npm", ["run", "t", ...args], {
			cwd: dir,
			env: {
				...process.env,
				WFC_RUN_VITEST_BIN: bin,
				CLAUDE_PROJECT_DIR: dir,
				...buildQuietLoadEnv(dir),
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

	it("refuses a --queue written without --, naming the form that queues, and runs nothing", async () => {
		const result = await npmRun(["--queue"]);
		expect(result.code).toBe(1);
		expect(result.stderr).toContain("\n  npm run t -- --queue\n");
		expect(result.ran).toBe(false);
	});

	it("puts a swallowed flag's value back after it, past the words the script bakes in", async () => {
		const result = await npmRun(["--retest", "a.test.ts"], " --changed");
		expect(result.code).toBe(1);
		expect(result.stderr).toContain("\n  npm run t -- --retest a.test.ts\n");
		expect(result.ran).toBe(false);
	});

	it.each([
		[["--changed", "--adopt", "x"], "--changed and --adopt"],
		[["--adopt", "x", "--retest", "a.test.ts"], "--adopt and --retest"],
		[["--retest", "a.test.ts", "--changed"], "--retest and --changed"],
	])(
		"refuses %j, naming its selection flags in argv order, and runs nothing (#2764)",
		async (args, named) => {
			const result = await npmRun(["--", ...args]);
			expect(result.code).toBe(1);
			expect(result.stderr).toContain(`${named} each pick the run's tests`);
			expect(result.ran).toBe(false);
		},
	);

	it("refuses vitest's --no-cache written after --, naming --fresh, and runs nothing (#4790)", async () => {
		const result = await npmRun(["--", "--no-cache"]);
		expect(result.code).toBe(1);
		expect(result.stderr).toContain("pass --fresh");
		expect(result.ran).toBe(false);
	});

	it("runs a flag written after --, which npm passes through", async () => {
		const result = await npmRun(["--", ...WHOLE]);
		expect(result.stderr).not.toContain("NPM TOOK");
		expect(result.ran).toBe(true);
	});
});

describe("the stall watchdog", () => {
	async function parked(root: string, inflightFile?: string) {
		const child = parkedChild();
		const err = sink();
		const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
		try {
			const code = await main(WHOLE, {
				spawnFn: () => child,
				root,
				stall: 20,
				err,
				...(inflightFile ? { inflightFile } : {}),
			});
			return { code, said: err.text.join(""), child };
		} finally {
			stdout.mockRestore();
		}
	}

	it("kills a run that has emitted nothing, and fails it as SUITE STALLED", async () => {
		const root = repo();

		const { code, said, child } = await parked(root);

		expect(child.signals).toEqual(["SIGKILL"]);
		expect(code).toBe(1);
		expect(said).toContain("SUITE STALLED");
	});

	it("names the module that started and never finished", async () => {
		const root = repo();
		const at = path.join(root, "run.inflight.json");
		fs.writeFileSync(
			at,
			JSON.stringify({
				open: [
					{
						module: path.join(root, "slow.test.ts"),
						stage: "running its tests",
					},
				],
				finished: [],
			}),
		);

		const { said } = await parked(root, at);

		expect(said).toContain("slow.test.ts — running its tests");
	});

	it("says so plainly when nothing was recorded, rather than implying an empty run", async () => {
		const root = repo();

		const { said } = await parked(root);

		expect(said).toContain("No module was recorded as in flight");
	});

	it("points at the blocking call rather than at worker settings", async () => {
		const root = repo();

		const { said } = await parked(root);

		expect(said).toContain("STOPPED run, not a slow one");
		expect(said).toContain("WFC_TEST_STALL_MS");
	});

	it("does not fire while the child is still producing output", async () => {
		const root = repo();
		const child = parkedChild();
		const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
		const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
		const beat = setInterval(() => child.stdout.write("."), 25);
		const run = main(WHOLE, { spawnFn: () => child, root, stall: 400 });
		await new Promise((r) => setTimeout(r, 120));
		clearInterval(beat);
		const midway = [...child.signals];
		child.stdout.end();
		child.stderr.end();
		child.emit("close", 0);
		const code = await run;
		stderr.mockRestore();
		stdout.mockRestore();

		expect(midway).toEqual([]);
		expect(code).toBe(0);
	});

	it("fails a stalled run even where the child reports success", async () => {
		const root = repo();
		const child = parkedChild();
		child.kill = () => {
			child.signals.push("SIGKILL");
			child.stdout.end();
			child.stderr.end();
			child.emit("close", 0);
			return true;
		};
		const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
		const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
		const code = await main(WHOLE, {
			spawnFn: () => child,
			root,
			stall: 20,
		});
		stderr.mockRestore();
		stdout.mockRestore();

		expect(code).toBe(1);
	});

	// guess: several beats per stall window, enough windows to outlast one by far, #5892
	const BeatMs = 25;
	const StallMs = 4 * BeatMs;

	function beating(stall: number, beatFor: number) {
		const root = repo();
		const at = path.join(root, "run.inflight.json");
		fs.writeFileSync(at, JSON.stringify({ open: [], finished: [] }));
		const child = parkedChild();
		const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
		const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
		const beat = setInterval(() => {
			const t = new Date();
			fs.utimesSync(at, t, t);
		}, BeatMs);
		const quiet = setTimeout(() => clearInterval(beat), beatFor);
		const run = main(WHOLE, {
			spawnFn: () => child,
			root,
			stall,
			inflightFile: at,
		});
		const done = () => {
			clearInterval(beat);
			clearTimeout(quiet);
			stderr.mockRestore();
			stdout.mockRestore();
		};
		return { child, run, done };
	}

	async function onFakeClock(body: () => Promise<void>) {
		vi.useFakeTimers({
			toFake: [
				"setTimeout",
				"clearTimeout",
				"setInterval",
				"clearInterval",
				"Date",
			],
		});
		try {
			await body();
		} finally {
			vi.useRealTimers();
		}
	}

	it("does not fire while the in-flight record keeps being touched", () =>
		onFakeClock(async () => {
			const sampleAt = 12 * StallMs;
			const { child, run, done } = beating(StallMs, sampleAt + StallMs);
			await vi.advanceTimersByTimeAsync(sampleAt);
			const midway = [...child.signals];
			child.stdout.end();
			child.stderr.end();
			child.emit("close", 0);
			const code = await run;
			done();

			expect(midway).toEqual([]);
			expect(code).toBe(0);
		}));

	it("still fires once the beats stop", () =>
		onFakeClock(async () => {
			const beatFor = 3 * StallMs;
			const { child, run, done } = beating(StallMs, beatFor);
			await vi.advanceTimersByTimeAsync(beatFor - 1);
			const midway = [...child.signals];
			await vi.advanceTimersByTimeAsync(2 * StallMs);
			const code = await run;
			done();

			expect(midway).toEqual([]);
			expect(child.signals).toEqual(["SIGKILL"]);
			expect(code).toBe(1);
		}));

	it("says so when the kill cannot be recorded, rather than reading as no kill", async () => {
		const root = repo();
		fs.mkdirSync(path.join(root, ".claude", "tmp"), { recursive: true });
		fs.writeFileSync(path.join(root, ".claude", "tmp", "markers"), "");

		const { code, said } = await parked(root);

		expect(code).toBe(1);
		expect(said).toContain("This kill was not recorded");
	});

	it("records the kill as a stalled red, naming what was in flight and what finished", async () => {
		const root = repo();
		const at = path.join(root, "run.inflight.json");
		const slow = path.join(root, "slow.test.ts");
		const done = path.join(root, "done.test.ts");
		fs.writeFileSync(
			at,
			JSON.stringify({
				open: [{ module: slow, stage: "running its tests" }],
				finished: [done],
			}),
		);

		await parked(root, at);

		const reds = readFailures({ root });
		expect(reds).toHaveLength(1);
		expect(reds[0]).toMatchObject({
			stalled: true,
			stallMs: 20,
			inflight: [{ module: slow, stage: "running its tests" }],
			finished: [done],
		});
		expect(reds[0].scope).toEqual({
			full: "flag",
			fullCause: "coverage",
			resolvedFiles: 0,
		});
	});

	it("is disabled by a zero ceiling", async () => {
		const root = repo();
		const child = parkedChild();
		const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
		const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
		const run = main(WHOLE, { spawnFn: () => child, root, stall: 0 });
		await new Promise((r) => setTimeout(r, 120));
		const midway = [...child.signals];
		child.stdout.end();
		child.stderr.end();
		child.emit("close", 0);
		await run;
		stderr.mockRestore();
		stdout.mockRestore();

		expect(midway).toEqual([]);
	});
});

describe("the stall ceiling from the environment", () => {
	const stallEnv = "WFC_TEST_STALL_MS";
	const defaultMs = 300_000;
	let said = "";

	async function killedAfter(ms: number) {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
		const err = sink();
		const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
		const child = parkedChild();
		let spawned: () => void = noop;
		const up = new Promise<void>((resolve) => {
			spawned = resolve;
		});
		const root = repo();
		try {
			const run = main(WHOLE, {
				spawnFn: () => {
					spawned();
					return child;
				},
				root,
				inflightFile: path.join(root, "run.inflight.json"),
				err,
			});
			await up;
			await vi.advanceTimersByTimeAsync(ms);
			const killed = child.signals.length > 0;
			if (!killed) child.emit("close", 0);
			await run;
			said = err.text.join("");
			return killed;
		} finally {
			vi.useRealTimers();
			stdout.mockRestore();
		}
	}

	it("defaults where the variable is unset or empty", async () => {
		for (const value of [undefined, ""]) {
			vi.stubEnv(stallEnv, value);
			expect(await killedAfter(defaultMs - 1)).toBe(false);
			expect(await killedAfter(defaultMs)).toBe(true);
		}
	});

	it("takes a number that is given", async () => {
		vi.stubEnv(stallEnv, "1000");
		expect(await killedAfter(999)).toBe(false);
		expect(await killedAfter(1000)).toBe(true);
	});

	it("takes zero, which disables the watchdog", async () => {
		vi.stubEnv(stallEnv, "0");
		await killedAfter(defaultMs * 10);
		expect(said).not.toContain("SUITE STALLED");
		expect(said).toContain("SUITE CEILING");
	});

	it("ignores a value that is not a number, rather than disarming", async () => {
		for (const value of ["five minutes", "-1"]) {
			vi.stubEnv(stallEnv, value);
			expect(await killedAfter(defaultMs - 1)).toBe(false);
			expect(await killedAfter(defaultMs)).toBe(true);
		}
	});
});

describe("the suite ceiling", () => {
	async function run(
		root: string,
		child: ReturnType<typeof parkedChild>,
		opts: { stall: number; ceiling: number; inflightFile?: string },
		argv = WHOLE,
	) {
		const err = sink();
		const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
		try {
			const code = await main(argv, {
				spawnFn: () => child,
				root,
				err,
				...opts,
			});
			return { code, said: err.text.join("") };
		} finally {
			stdout.mockRestore();
		}
	}

	function printingChild() {
		const child = parkedChild();
		const dots = setInterval(() => child.stdout.write("."), 5);
		child.on("close", () => clearInterval(dots));
		return child;
	}

	it("kills a run that keeps printing past it and fails it, its report naming the ceiling and that no setting raises it", async () => {
		const root = repo();
		const child = printingChild();

		const { code, said } = await run(root, child, {
			stall: 60_000,
			ceiling: 100,
		});

		expect(child.signals).toEqual(["SIGKILL"]);
		expect(code).toBe(1);
		expect(said).toMatch(
			/SUITE CEILING — killed \d+\.\ds after vitest spawned, at the 0\.1s ceiling \(#2667\)/,
		);
		expect(said).toContain(CEILING_CLOSE.join("\n"));
		expect(said).not.toContain("SUITE STALLED");
	});

	it("names the files in flight, then those never started, then how many finished", async () => {
		const root = repo();
		const at = path.join(root, "run.inflight.json");
		const [a, b, c, d] = ["a", "b", "c", "d"].map((n) =>
			path.join(root, `${n}.test.ts`),
		);
		fs.writeFileSync(
			at,
			JSON.stringify({
				open: [{ module: b, stage: "running its tests" }],
				finished: [a],
				scheduled: [a, b, c, d],
			}),
		);

		const { said } = await run(root, printingChild(), {
			stall: 60_000,
			ceiling: 50,
			inflightFile: at,
		});

		const order = [
			"b.test.ts — running its tests",
			"Never started: 2",
			"c.test.ts",
			"d.test.ts",
			"Finished: 1 file(s).",
		].map((line) => said.indexOf(line));
		expect(order.every((i) => i >= 0)).toBe(true);
		expect([...order].sort((x, y) => x - y)).toEqual(order);
	});

	it("says so where no schedule was recorded, rather than naming none", async () => {
		const { said } = await run(repo(), printingChild(), {
			stall: 60_000,
			ceiling: 50,
		});

		expect(said).toContain("No schedule was recorded");
	});

	it("writes no certificate and one fail record of its own kind", async () => {
		const root = repo();
		const at = path.join(root, "run.inflight.json");
		const slow = path.join(root, "slow.test.ts");
		const left = path.join(root, "left.test.ts");
		fs.writeFileSync(
			at,
			JSON.stringify({
				open: [{ module: slow, stage: "loading" }],
				finished: [],
				scheduled: [slow, left],
			}),
		);

		await run(root, printingChild(), {
			stall: 60_000,
			ceiling: 50,
			inflightFile: at,
		});

		const reds = readFailures({ root });
		expect(reds).toHaveLength(1);
		expect(reds[0]).toMatchObject({
			ceilingKill: true,
			ceilingMs: 50,
			inflight: [{ module: slow, stage: "loading" }],
			finished: [],
			neverStarted: [left],
		});
		expect(reds[0].stalled).toBeUndefined();
		expect(reds[0].scope).toEqual({
			full: "flag",
			fullCause: "coverage",
			resolvedFiles: 0,
		});
		expect(typeof reds[0].startedAt).toBe("string");
		expect(typeof reds[0].durationMs).toBe("number");
		expect(reds[0].argv).toEqual(expect.any(Array));
		expect(reds[0].machine).toMatchObject({ load1: expect.anything() });
	});

	it("records a whole run's `full` in its kill's scope (#3237, #5875)", async () => {
		const root = repo();
		await run(root, printingChild(), { stall: 60_000, ceiling: 50 }, [
			"--full=push-gate",
			SHARED_FLAG,
		]);

		const reds = readFailures({ root });
		expect(reds).toHaveLength(1);
		expect(reds[0]).toMatchObject({
			ceilingKill: true,
			scope: { full: "flag" },
		});
	});

	it("settles at 1 where `close` never arrives, and lets go of the pipes", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
		const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
		const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
		const child = parkedChild();
		child.kill = (signal = "SIGTERM") => {
			child.signals.push(signal);
			return true;
		};
		try {
			const done = main(WHOLE, {
				spawnFn: () => child,
				root: repo(),
				stall: 0,
				ceiling: 50,
			});
			await vi.advanceTimersByTimeAsync(50 + 10_000);

			expect(await done).toBe(1);
			expect([child.stdout.destroyed, child.stderr.destroyed]).toEqual([
				true,
				true,
			]);
		} finally {
			vi.useRealTimers();
			stderr.mockRestore();
			stdout.mockRestore();
		}
	});

	it("leaves the silence watchdog firing first on a silent run", async () => {
		const root = repo();

		const { code, said } = await run(root, parkedChild(), {
			stall: 20,
			ceiling: 60_000,
		});

		expect(code).toBe(1);
		expect(said).toContain("SUITE STALLED");
		expect(said).not.toContain("SUITE CEILING");
		expect(readFailures({ root })).toMatchObject([{ stalled: true }]);
	});

	it("still kills a silent run where the watchdog is off", async () => {
		const child = parkedChild();

		const { code, said } = await run(repo(), child, { stall: 0, ceiling: 50 });

		expect(child.signals).toEqual(["SIGKILL"]);
		expect(code).toBe(1);
		expect(said).toContain("SUITE CEILING");
	});

	describe("from the environment", () => {
		async function killedAfter(ms: number) {
			vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
			const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
			const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
			const child = parkedChild();
			let spawned: () => void = noop;
			const up = new Promise<void>((resolve) => {
				spawned = resolve;
			});
			const root = repo();
			try {
				const done = main(WHOLE, {
					spawnFn: () => {
						spawned();
						return child;
					},
					root,
					stall: 0,
					inflightFile: path.join(root, "run.inflight.json"),
				});
				await up;
				await vi.advanceTimersByTimeAsync(ms);
				const killed = child.signals.length > 0;
				if (!killed) child.emit("close", 0);
				await done;
				return killed;
			} finally {
				vi.useRealTimers();
				stderr.mockRestore();
				stdout.mockRestore();
			}
		}

		it("takes a lower value", async () => {
			vi.stubEnv(CEILING_ENV, "1000");
			expect(await killedAfter(999)).toBe(false);
			expect(await killedAfter(1000)).toBe(true);
		});

		it.each([String(CEILING_MS * 2), "0", "fourteen minutes", "-1"])(
			"keeps the ceiling in force against %s",
			async (value) => {
				vi.stubEnv(CEILING_ENV, value);
				expect(await killedAfter(CEILING_MS - 1)).toBe(false);
				expect(await killedAfter(CEILING_MS)).toBe(true);
			},
		);
	});

	describe("on real processes", { timeout: REAL_CHILD_TIMEOUT_MS }, () => {
		function standIn(dir: string, deadlineFile: string) {
			const bin = path.join(dir, "fake-vitest.sh");
			fs.writeFileSync(
				bin,
				[
					"#!/bin/sh",
					`sleep 300 & echo $! > ${shellQuote(`${dir}/grandchild`)}`,
					`echo $$ > ${shellQuote(`${dir}/child`)}`,
					`while [ ! -s ${shellQuote(deadlineFile)} ]; do sleep 0.01; done`,
					`cp ${shellQuote(deadlineFile)} ${shellQuote(`${dir}/deadline-seen`)}`,
					`touch ${shellQuote(`${dir}/ready`)}`,
					"while :; do echo .; sleep 0.05; done",
					"",
				].join("\n"),
			);
			fs.chmodSync(bin, 0o755);
			return bin;
		}

		it("kills the whole group, a grandchild included, and drops its deadline", async () => {
			const root = repo();
			const deadlineFile = path.join(root, "deadline");
			vi.stubEnv(DEADLINE_ENV, deadlineFile);
			const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
			const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
			const bin = standIn(root, deadlineFile);
			let code: number;
			try {
				code = await main(WHOLE, {
					root,
					bin,
					stall: 0,
					ceiling: 3000,
					expand: () => null,
					inflightFile: path.join(root, "run.inflight.json"),
				});
			} finally {
				stderr.mockRestore();
				stdout.mockRestore();
			}
			expect(fs.existsSync(path.join(root, "ready"))).toBe(true);

			const child = Number(fs.readFileSync(path.join(root, "child"), "utf8"));
			const grandchild = Number(
				fs.readFileSync(path.join(root, "grandchild"), "utf8"),
			);
			const [deadline, pgid] = fs
				.readFileSync(path.join(root, "deadline-seen"), "utf8")
				.trim()
				.split(" ")
				.map(Number);
			expect(code).toBe(1);
			expect(pgid).toBe(child);
			expect(Number.isInteger(deadline)).toBe(true);
			expect(fs.existsSync(deadlineFile)).toBe(false);
			const by = Date.now() + 10_000;
			while (!(isDead(child) && isDead(grandchild)) && Date.now() < by)
				await new Promise((r) => setTimeout(r, 50));
			expect([isDead(child), isDead(grandchild)]).toEqual([true, true]);
		});
	});
});

describe("a reparented worker with no user scope", {
	timeout: REAL_CHILD_TIMEOUT_MS,
}, () => {
	function standIn(root: string) {
		const bin = path.join(root, "fake-vitest.sh");
		fs.writeFileSync(
			bin,
			[
				"#!/bin/sh",
				`setsid sleep 300 </dev/null >/dev/null 2>&1 & echo $! > ${shellQuote(`${root}/worker.tmp`)}`,
				`echo $$ > ${shellQuote(`${root}/child`)}`,
				`mv ${shellQuote(`${root}/worker.tmp`)} ${shellQuote(`${root}/worker`)}`,
				"exec sleep 300",
				"",
			].join("\n"),
		);
		fs.chmodSync(bin, 0o755);
		return bin;
	}

	const pidIn = (root: string, name: string) =>
		Number(fs.readFileSync(path.join(root, name), "utf8"));

	async function diedWithin(pid: number) {
		const by = Date.now() + 10_000;
		while (!isDead(pid) && Date.now() < by)
			await new Promise((r) => setTimeout(r, 50));
		const alive = !isDead(pid);
		if (alive) process.kill(pid, "SIGKILL");
		return !alive;
	}

	it("kills it after a stall kill", async () => {
		const root = repo();
		const bin = standIn(root);
		const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
		const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
		let code: number;
		try {
			code = await main(WHOLE, {
				root,
				bin,
				spawnFn: realSpawn,
				stall: 1000,
				expand: () => null,
				inflightFile: path.join(root, "run.inflight.json"),
			});
		} finally {
			stderr.mockRestore();
			stdout.mockRestore();
		}
		expect(code).toBe(1);
		expect(isDead(pidIn(root, "child"))).toBe(true);
		expect(await diedWithin(pidIn(root, "worker"))).toBe(true);
	});

	function wrapperTmp(root: string) {
		const at = path.join(root, "wrapper-tmp");
		fs.mkdirSync(at, { recursive: true });
		return at;
	}

	async function launchWrapper(root: string, killCarrierSource = "") {
		const wrapper = realSpawn(
			process.execPath,
			[
				"-e",
				`require(${JSON.stringify(path.resolve("scripts/run-vitest.js"))}).main(
					${JSON.stringify(WHOLE)},
					{
						root: ${JSON.stringify(root)},
						bin: ${JSON.stringify(standIn(root))},
						spawnFn: require("node:child_process").spawn,
						stall: 0,
						expand: () => null,
						out: { write: () => true },
						err: { write: () => true },
						inflightFile: ${JSON.stringify(path.join(root, "run.inflight.json"))},
						${killCarrierSource && `killCarrier: ${killCarrierSource},`}
					},
				);`,
			],
			{
				stdio: ["ignore", "ignore", "pipe"],
				env: { ...process.env, TMPDIR: wrapperTmp(root) },
			},
		);
		let stderr = "";
		wrapper.stderr?.on("data", (chunk) => {
			stderr += String(chunk);
		});
		const ready = path.join(root, "worker");
		const by = Date.now() + 10_000;
		while (!fs.existsSync(ready) && Date.now() < by)
			await new Promise((r) => setTimeout(r, 50));
		return {
			stderr: () => stderr,
			kill: (signal: NodeJS.Signals) =>
				new Promise<void>((resolve) => {
					wrapper.on("close", () => resolve());
					wrapper.kill(signal);
				}),
		};
	}

	it("kills it when the wrapper is SIGTERMed", async () => {
		const root = repo();
		await (await launchWrapper(root)).kill("SIGTERM");
		expect(await diedWithin(pidIn(root, "worker"))).toBe(true);
		expect(
			fs
				.readdirSync(wrapperTmp(root))
				.filter((n) => n.startsWith("wfc-vitest-")),
		).toEqual([]);
	});

	it("names a carrier kill that fails on a SIGTERM (#3528)", async () => {
		const root = repo();
		const wrapper = await launchWrapper(
			root,
			`() => { throw Object.assign(new Error("EPERM"), { code: "EPERM" }); }`,
		);
		await wrapper.kill("SIGTERM");
		const worker = pidIn(root, "worker");
		const child = pidIn(root, "child");
		for (const pid of [worker, child])
			if (!isDead(pid)) process.kill(pid, "SIGKILL");
		expect(wrapper.stderr()).toMatch(
			/a process of this run could not be killed \(EPERM\)/,
		);
	});

	it("leaves it to the next run's sweep when the wrapper is SIGKILLed (#3528)", async () => {
		const root = repo();
		await (await launchWrapper(root)).kill("SIGKILL");
		const ours = new Set([pidIn(root, "worker"), pidIn(root, "child")]);
		let said = "";
		sweepAtStart({
			err: {
				write: (s: string) => {
					said += s;
				},
			},
			kill: (pid: number, signal: NodeJS.Signals) => {
				if (!ours.has(pid))
					throw Object.assign(new Error("ESRCH"), { code: "ESRCH" });
				process.kill(pid, signal);
			},
		});
		expect(said).not.toMatch(/could not be killed/);
		expect(await diedWithin(pidIn(root, "worker"))).toBe(true);
	});
});

it("names what the start sweep killed and what it could not (#3528)", () => {
	const proc = path.join(repo(), "proc");
	writeEnviron(proc, 300, ["WFC_INFLIGHT_OWNER=900"]);
	writeEnviron(proc, 301, ["WFC_INFLIGHT_OWNER=900"]);
	let said = "";
	sweepAtStart({
		proc,
		alive: () => false,
		err: {
			write: (s: string) => {
				said += s;
			},
		},
		kill: (pid: number) => {
			if (pid === 301)
				throw Object.assign(new Error("EPERM"), { code: "EPERM" });
		},
	});
	expect(said).toBe(
		"killed 1 process(es) left by a killed run (wrapper pid 900).\n" +
			"a process of a killed run could not be killed (EPERM); it may still hold memory.\n",
	);
});

describe("the per-run in-flight file", () => {
	function envFrom(root: string) {
		const { spawnFn, calls } = spawnReturning({});
		const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
		return main(WHOLE, { spawnFn, root }).then(() => {
			stdout.mockRestore();
			return firstCall(calls).env;
		});
	}

	it("names a file of this run's own for the reporter to write", async () => {
		const env = await envFrom(repo());

		expect(env[INFLIGHT_ENV]).toContain(String(process.pid));
		expect(env[INFLIGHT_ENV]).not.toBe(
			path.join(repo(), ".claude", "tmp", "markers", ".test-inflight.json"),
		);
	});

	it("keeps its deadline file from a runner a test drives inside vitest (#2704)", async () => {
		const root = repo();
		vi.stubEnv(DEADLINE_ENV, path.join(root, "deadline"));

		const env = await envFrom(root);

		expect(env).not.toHaveProperty(DEADLINE_ENV);
	});
});

describe("vitest's own temp dir (#5108)", () => {
	it("goes with a run killed before vitest's close, and never lands in the real temp dir", async () => {
		const root = repo();
		const real = fs.mkdtempSync(path.join(os.tmpdir(), "vitest-own-tmp-"));
		vi.stubEnv("TMPDIR", real);
		let cacheDir = "";
		const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
		try {
			await main(WHOLE, {
				spawnFn: (
					_bin: string,
					_args: string[],
					opts: { env: Record<string, string> },
				) => {
					cacheDir = path.join(opts.env.TMPDIR, "V1StGXR8_Z5jdHi6B-myT");
					fs.mkdirSync(path.join(cacheDir, "client"), { recursive: true });
					fs.mkdirSync(path.join(cacheDir, "ssr"));
					return fakeChild({ signal: "SIGKILL" });
				},
				root,
				killCarrier: () => true,
			});
		} finally {
			stdout.mockRestore();
		}
		expect(path.dirname(cacheDir)).not.toBe(real);
		expect(path.basename(path.dirname(cacheDir))).toMatch(
			new RegExp(`^wfc-vitest-${process.pid}-`),
		);
		expect(fs.existsSync(cacheDir)).toBe(false);
		const dirsLeft = fs
			.readdirSync(real, { withFileTypes: true })
			.filter((e) => e.isDirectory());
		expect(dirsLeft).toEqual([]);
	});
});

const world = (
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

const refillWorld = () => {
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

const pushWorld = (ref = "origin/main") => {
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

describe("the run-cost report after the suite's summary (#1883)", () => {
	const costPrefix = "RUN COST:";

	let tree: string;
	let ghDir: string;
	let ghStub: string;
	beforeAll(() => {
		ghDir = fs.mkdtempSync(path.join(os.tmpdir(), "run-cost-gh-"));
		ghStub = stubGhScript(ghDir, "#!/bin/sh\necho '[]'\n").gh;
		tree = repo();
		dirs.pop();
		const git = (...args: string[]) => cp.spawnSync("git", args, { cwd: tree });
		fs.writeFileSync(path.join(tree, "old.test.ts"), "// old\n");
		fs.writeFileSync(path.join(tree, "reader.test.ts"), "// reader\n");
		fs.writeFileSync(
			path.join(ghDir, "timings.csv"),
			"# run: 41\n# sha: a21957804bab\nfile,seconds,tests,status,notRun\nreader.test.ts,5.00,1,passed,\n",
		);
		git("add", ".");
		git("commit", "-q", "-m", "tests");
		fs.writeFileSync(path.join(tree, "old.test.ts"), "// old, edited\n");
		fs.writeFileSync(path.join(tree, "new.test.ts"), "// new\n");
	});
	afterAll(() => {
		fs.rmSync(tree, { recursive: true, force: true });
		fs.rmSync(ghDir, { recursive: true, force: true });
	});

	function spawnTiming(written: string | null, code: number) {
		return (
			_bin: string,
			_args: string[],
			opts: { env: Record<string, string> },
		) => {
			if (written !== null) fs.writeFileSync(opts.env[TIMINGS_ENV], written);
			return fakeChild({ stdoutChunks: ["Test Files  3 passed\n"], code });
		};
	}

	async function run(written: string | null, code = 0) {
		const io = fakeFs();
		const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
		let result: number;
		let said: string;
		try {
			result = await main(WHOLE, {
				spawnFn: spawnTiming(written, code),
				root: tree,
				fs: io,
				timingsFile: path.join(qdir(), "timings.json"),
			});
			said = stdout.mock.calls.map((c) => String(c[0])).join("");
		} finally {
			stdout.mockRestore();
		}
		const log = Object.values(io.written)
			.map((chunks) => Buffer.concat(chunks).toString())
			.join("");
		const costLines = said
			.split("\n")
			.filter((line) => line.startsWith(costPrefix));
		return { result, said, log, costLines };
	}

	const timed = (seconds: Record<string, number>) =>
		JSON.stringify({
			seconds: Object.fromEntries(
				Object.entries(seconds).map(([f, s]) => [path.join(tree, f), s]),
			),
			notRun: {},
		});

	beforeEach(() => {
		vi.stubEnv("CI", "");
		vi.stubEnv("WFC_GH", ghStub);
		vi.stubEnv("WFC_SHARD_TIMINGS", path.join(ghDir, "timings.csv"));
	});

	it.each([0, 3])(
		"names a new file over budget and marks a pre-existing one, the exit staying the suite's %i",
		async (code) => {
			const { result, said, log, costLines } = await run(
				timed({ "new.test.ts": 12, "old.test.ts": 15, "reader.test.ts": 30 }),
				code,
			);
			expect(result).toBe(code);
			expect(costLines).toHaveLength(3);
			expect(costLines[0]).toMatch(
				/old\.test\.ts took 15\.0 s.*pre-existing.*open ticket: none/,
			);
			expect(costLines[1]).toMatch(
				/new\.test\.ts took 12\.0 s.*new since HEAD/,
			);
			expect(costLines[2]).toContain("2 of 2 new or changed test file(s)");
			expect(said.indexOf("Test Files")).toBeLessThan(said.indexOf(costPrefix));
			for (const line of costLines) expect(log).toContain(line);
		},
	);

	it("never names a file the run selected only as a reader", async () => {
		const { costLines } = await run(timed({ "reader.test.ts": 30 }));
		expect(costLines).toEqual([]);
	});

	it("prints nothing where the reporter left no timings", async () => {
		const { result, costLines } = await run(null);
		expect(result).toBe(0);
		expect(costLines).toEqual([]);
	});

	it("prints one fail-open line on timings it cannot read, the exit staying the suite's", async () => {
		const { result, costLines } = await run("not json", 0);
		expect(result).toBe(0);
		expect(costLines).toHaveLength(1);
		expect(costLines[0]).toContain("the suite's verdict stands");
	});

	it("under CI names a recorded file grown past its record, though the diff never touched it", async () => {
		vi.stubEnv("CI", "true");
		const { costLines } = await run(
			timed({ "new.test.ts": 12, "reader.test.ts": 30 }),
		);
		expect(costLines).toHaveLength(2);
		expect(costLines[0]).toMatch(
			/reader\.test\.ts took 30\.0 s, 6\.00x its 5\.0 s on CI run 41.*grown/,
		);
		expect(costLines[1]).toContain("1 of 1 test file(s)");
	});
});

describe("`--changed`, expanded against the read graph (mantahostels#2095)", () => {
	const fullSuiteCost = /~\d+s wall run/;

	function exec({
		changed = [] as string[],
		selects = [] as string[],
		throws = false,
	}) {
		const calls: string[][] = [];
		const fn = (file: string, args: string[]) => {
			calls.push([file, ...args]);
			if (throws) throw new Error("boom");
			return `${(args[0] === "diff" ? changed : selects).join("\n")}\n`;
		};
		return { fn, calls };
	}

	const plan = (
		argv: string[],
		edges: Record<string, string[]>,
		io: ReturnType<typeof exec>,
		err: { write: (s: string) => unknown } = { write: () => true },
	) =>
		expandChanged(argv, {
			root: "/repo",
			bin: "/repo/node_modules/.bin/vitest",
			execFn: io.fn,
			loadEdges: () => edges,
			err,
		});

	describe("finding the flag", () => {
		it("reads a bare --changed as taking no ref", () => {
			expect(changedFlag(["--changed"])).toEqual({
				at: 0,
				span: 1,
				ref: null,
			});
		});

		it("takes the following word as the ref", () => {
			expect(changedFlag(["--reporter", "dot", "--changed", "HEAD~2"])).toEqual(
				{ at: 2, span: 2, ref: "HEAD~2" },
			);
		});

		it("does not swallow a following FLAG as the ref", () => {
			expect(changedFlag(["--changed", "--reporter"])).toEqual({
				at: 0,
				span: 1,
				ref: null,
			});
		});

		it("reads the --changed=<ref> spelling", () => {
			expect(changedFlag(["--changed=origin/main"])).toEqual({
				at: 0,
				span: 1,
				ref: "origin/main",
			});
		});

		it("is null where argv carries no --changed at all", () => {
			expect(changedFlag(["run", "-t", "corpus"])).toBeNull();
		});
	});

	it("leaves an argv without --changed entirely alone", () => {
		expect(plan(["-t", "corpus"], {}, exec({}))).toBeNull();
	});

	it("adds the runtime readers of a changed document to vitest's own selection", () => {
		const got = present(
			plan(
				["--changed"],
				{ "docs/fixture-map.md": ["a.test.ts", "b.test.ts"] },
				exec({ changed: ["docs/fixture-map.md"], selects: [] }),
			),
		);
		expect(got.own).toEqual([]);
		expect(got.added).toEqual(["a.test.ts", "b.test.ts"]);
		expect(got.files).toEqual(["a.test.ts", "b.test.ts"]);
	});

	it("does not double-count a file vitest already selected", () => {
		const got = present(
			plan(
				["--changed"],
				{ "docs/fixture-map.md": ["a.test.ts", "b.test.ts"] },
				exec({ changed: ["docs/fixture-map.md"], selects: ["a.test.ts"] }),
			),
		);
		expect(got.own).toEqual(["a.test.ts"]);
		expect(got.added).toEqual(["b.test.ts"]);
		expect(got.files).toEqual(["a.test.ts", "b.test.ts"]);
	});

	it("changes nothing about the ordinary path: a source file with no manifest entry selects exactly what vitest selected", () => {
		const got = present(
			plan(
				["--changed"],
				{ "docs/fixture-map.md": ["a.test.ts"] },
				exec({
					changed: ["scripts/thing.js"],
					selects: ["scripts/thing.test.ts"],
				}),
			),
		);
		expect(got.added).toEqual([]);
		expect(got.files).toEqual(["scripts/thing.test.ts"]);
	});

	it("names the added files and the document each one reads, apart from vitest's own count", () => {
		const got = present(
			plan(
				["--changed"],
				{ "docs/fixture-doc.md": ["b.test.ts"] },
				exec({ changed: ["docs/fixture-doc.md"], selects: ["a.test.ts"] }),
			),
		);
		expect(got.banner).toContain("1 from vitest's import graph");
		expect(got.banner).toContain("1 added from the read graph");
		expect(got.banner).toContain("+ b.test.ts — reads docs/fixture-doc.md");
		expect(got.banner).not.toContain("+ a.test.ts");
	});

	it("counts the readers it does not list, rather than printing all of them", () => {
		const many = Array.from({ length: 20 }, (_, i) => `t${i}.test.ts`);
		const got = present(
			plan(
				["--changed"],
				{ "docs/fixture-doc.md": many },
				exec({ changed: ["docs/fixture-doc.md"] }),
			),
		);
		expect(got.banner).toContain("… and 8 more");
		expect(got.files).toHaveLength(20);
	});

	it("hands vitest the file list in place of the flag, keeping every other argument", () => {
		const got = present(
			plan(
				["--reporter", "dot", "--changed", "HEAD~1", "--bail", "1"],
				{ "docs/fixture-doc.md": ["b.test.ts"] },
				exec({ changed: ["docs/fixture-doc.md"], selects: ["a.test.ts"] }),
			),
		);
		expect(got.argv).toEqual([
			"--reporter",
			"dot",
			"--bail",
			"1",
			"--passWithNoTests",
			"a.test.ts",
			"b.test.ts",
		]);
		expect(got.argv).not.toContain("--changed");
		expect(got.argv).not.toContain("HEAD~1");
	});

	it("asks git alone about the ref, keeping renames and deletions on its side, and hands vitest the paths (#6638)", () => {
		const io = exec({ changed: ["docs/fixture-doc.md"], selects: [] });
		plan(["--changed", "HEAD~3"], {}, io);
		expect(io.calls[0]).toEqual([
			"git",
			"diff",
			"--name-only",
			"--no-renames",
			"HEAD~3",
		]);
		const list = present(io.calls.find((c) => c[1] === "list"));
		expect(list.slice(0, 3)).toEqual([
			"/repo/node_modules/.bin/vitest",
			"list",
			"--filesOnly",
		]);
		expect(list).not.toContain("--changed");
	});

	it("says so and runs nothing where the diff reaches no test file at all", () => {
		const got = present(
			plan(["--changed"], {}, exec({ changed: ["docs/fixture-untested.md"] })),
		);
		expect(got.files).toEqual([]);
		expect(got.banner).toContain("Nothing to run");
	});

	describe("the package.json warning (mantahostels#2132)", () => {
		it("warns, naming the whole-suite consequence and its wall cost, where the diff touches package.json", () => {
			const got = present(
				plan(
					["--changed"],
					{ "docs/fixture-doc.md": ["b.test.ts"] },
					exec({
						changed: [PACKAGE_JSON, "docs/fixture-doc.md"],
						selects: ["a.test.ts"],
					}),
				),
			);
			expect(got.banner).toContain("package.json");
			expect(got.banner).toContain("whole suite");
			expect(got.banner).toMatch(fullSuiteCost);
		});

		it("says nothing where the diff does not touch package.json", () => {
			const got = present(
				plan(
					["--changed"],
					{ "docs/fixture-doc.md": ["b.test.ts"] },
					exec({ changed: ["docs/fixture-doc.md"], selects: ["a.test.ts"] }),
				),
			);
			expect(got.banner).not.toContain("package.json");
		});

		it("does not change the selection, only the banner", () => {
			const withPkg = present(
				plan(
					["--changed"],
					{ "docs/fixture-doc.md": ["b.test.ts"] },
					exec({
						changed: [PACKAGE_JSON, "docs/fixture-doc.md"],
						selects: ["a.test.ts"],
					}),
				),
			);
			const without = present(
				plan(
					["--changed"],
					{ "docs/fixture-doc.md": ["b.test.ts"] },
					exec({ changed: ["docs/fixture-doc.md"], selects: ["a.test.ts"] }),
				),
			);
			expect(withPkg.files).toEqual(without.files);
			expect(withPkg.argv).toEqual(without.argv);
		});

		it("still warns where the diff reaches no test file at all", () => {
			const got = present(
				plan(["--changed"], {}, exec({ changed: [PACKAGE_JSON] })),
			);
			expect(got.banner).toContain("package.json");
			expect(got.banner).toContain("Nothing to run");
		});
	});

	it("falls open to today's behaviour where the manifest cannot be read, and says which command fixes it", () => {
		const said: string[] = [];
		const got = expandChanged(["--changed"], {
			root: "/repo",
			execFn: exec({}).fn,
			loadEdges: () => {
				throw new Error("ENOENT");
			},
			err: { write: (s: string) => said.push(s) },
		});
		expect(got).toBeNull();
		expect(said.join("")).toContain("generate-test-read-edges.js");
		expect(said.join("")).not.toContain("package.json");
	});

	it("says nothing about package.json where the manifest cannot be read but the diff does not touch it either", () => {
		const said: string[] = [];
		const got = expandChanged(["--changed"], {
			root: "/repo",
			execFn: exec({ changed: ["docs/fixture-doc.md"] }).fn,
			loadEdges: () => {
				throw new Error("ENOENT");
			},
			err: { write: (s: string) => said.push(s) },
		});
		expect(got).toBeNull();
		expect(said.join("")).not.toContain("package.json");
	});

	it("still says the manifest is unreadable even where the diff itself cannot be read either (mantahostels#2151)", () => {
		const said: string[] = [];
		const got = expandChanged(["--changed"], {
			root: "/repo",
			execFn: exec({ throws: true }).fn,
			loadEdges: () => {
				throw new Error("ENOENT");
			},
			err: { write: (s: string) => said.push(s) },
		});
		expect(got).toBeNull();
		expect(said.join("")).not.toContain("package.json");
		expect(said.join("")).toContain("generate-test-read-edges.js");
	});

	it("still warns on package.json where the manifest itself cannot be read, naming its wall cost and offering the read-edge regenerate command (mantahostels#2151)", () => {
		const said: string[] = [];
		const got = expandChanged(["--changed"], {
			root: "/repo",
			execFn: exec({ changed: [PACKAGE_JSON] }).fn,
			loadEdges: () => {
				throw new Error("ENOENT");
			},
			err: { write: (s: string) => said.push(s) },
		});
		expect(got).toBeNull();
		expect(said.join("")).toContain("package.json");
		expect(said.join("")).toMatch(fullSuiteCost);
		expect(said.join("")).toContain("generate-test-read-edges.js");
	});

	it("throws, naming the cause, where git or vitest will not answer (#2698)", () => {
		expect(() => plan(["--changed"], {}, exec({ throws: true }))).toThrow(
			"--changed could not be expanded",
		);
	});

	it("still records NO full certificate: the union lands in fileFilters (mantahostels#1230)", () => {
		const got = present(
			plan(
				["--changed"],
				{ "docs/fixture-doc.md": ["b.test.ts"] },
				exec({ changed: ["docs/fixture-doc.md"], selects: ["a.test.ts"] }),
			),
		);
		expect(
			isFullRun({
				sha: "x",
				scope: {
					nameFilter: null,
					fileFilters: got.files,
					changed: null,
					modulesRun: 2,
					modulesTotal: 2,
					tests: 2,
					skipped: 0,
				},
			}),
		).toBe(false);
	});

	it("selects the live manifest's readers of a tracked document — not 0, and not the whole suite", () => {
		expect(EDGES_FILE).toBe("docs/test-read-edges.json");

		const edges = JSON.parse(
			fs.readFileSync(
				path.join(REPO_ROOT, "docs/test-read-edges.json"),
				"utf8",
			),
		).edges;
		const doc = Object.keys(edges).sort(
			(a, b) => edges[b].length - edges[a].length,
		)[0];
		if (!doc) throw new Error("the live manifest records no readers at all");
		const got = present(
			plan(["--changed"], edges, exec({ changed: [doc], selects: [] })),
		);
		expect(got.files).toEqual(edges[doc]);
		expect(got.files.length).toBeGreaterThan(0);
		const distinctReaders = new Set(Object.values(edges).flat());
		expect(got.files.length).toBeLessThan(distinctReaders.size);
	});

	it("hands the union to vitest through main, with the flag gone", async () => {
		const { spawnFn, calls } = spawnReturning({ code: 0 });
		const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
		try {
			await main(["--changed"], {
				spawnFn,
				root: repo(),
				fs: fakeFs(),
				execFn: exec({
					changed: ["docs/fixture-doc.md"],
					selects: ["a.test.ts"],
				}).fn,
				loadEdges: () => ({ "docs/fixture-doc.md": ["b.test.ts"] }),
				out: { write: () => true },
			});
		} finally {
			stdout.mockRestore();
		}
		const { args } = firstCall(calls);
		expect(args).toEqual([
			"run",
			"--passWithNoTests",
			"a.test.ts",
			"b.test.ts",
		]);
	});

	it("selects every reader of a checker-only file on `--changed`, which the touched run's rule never reaches (#4967)", async () => {
		const anchors = ".claude/guard-registry-anchors.json";
		const { spawnFn, calls } = spawnReturning({ code: 0 });
		await main(["--changed"], {
			spawnFn,
			root: repo(),
			fs: fakeFs(),
			execFn: exec({ changed: [anchors] }).fn,
			loadEdges: () => ({
				[anchors]: ["b.test.ts", "scripts/check-guard-registry.test.ts"],
			}),
			out: { write: () => true },
		});
		const { args } = firstCall(calls);
		expect(args).toEqual([
			"run",
			"--passWithNoTests",
			"b.test.ts",
			"scripts/check-guard-registry.test.ts",
		]);
	});

	it("runs on a filter matching nothing where the union is empty, so a certificate is still written (#189 §6)", async () => {
		const { spawnFn, calls } = spawnReturning({ code: 0 });
		await expect(
			main(["--changed"], {
				spawnFn,
				root: repo(),
				fs: fakeFs(),
				execFn: exec({ changed: ["docs/fixture-untested.md"] }).fn,
				loadEdges: () => ({}),
				out: { write: () => true },
			}),
		).resolves.toBe(0);
		const { args } = firstCall(calls);
		expect(args).toEqual(["run", "--passWithNoTests", EMPTY_SELECTION_FILTER]);
	});

	describe("under --queue, selected before the queue is joined (#1016)", () => {
		const launch = async (
			argv: string[],
			{
				changed = [] as string[],
				selects = [] as string[],
				edges = {} as Record<string, string[]>,
				gateRead = undefined as
					| ((
							command: string,
							weight: unknown,
							climb: number,
							reads: GateReads,
					  ) => null)
					| undefined,
				root = repo(),
			} = {},
		) => {
			const { spawnFn, calls } = spawnReturning({ code: 0 });
			const joined = vi.fn();
			const gate = vi.fn(() => null);
			const out: string[] = [];
			const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
			let code: number;
			try {
				code = await main(argv, {
					spawnFn,
					root,
					fs: fakeFs(),
					execFn: exec({ changed, selects }).fn,
					loadEdges: () => edges,
					renderEdges: () => ({}),
					out: { write: (s: string) => out.push(s) },
					queueDir: qdir(),
					queueFs: { ...fs, writeFileSync: joined },
					...(gateRead ? { gateRead } : { gate }),
				});
			} finally {
				stdout.mockRestore();
			}
			return {
				code,
				joined,
				gate,
				out: out.join(""),
				...firstCallIfAny(calls),
			};
		};

		it("never joins the queue where the selection is empty, and says so", async () => {
			const got = await launch(["--queue", "--changed"], {
				changed: ["docs/fixture-untested.md"],
			});
			expect(got.joined).not.toHaveBeenCalled();
			expect(got.gate).not.toHaveBeenCalled();
			expect(got.code).toBe(0);
			expect(got.out).toMatch(
				/reaches no test file, so this run skips the queue \(#1016\)\.\n/,
			);
		});

		it("hands the child what an unqueued empty run does, so its certificate reads the same", async () => {
			const queued = await launch(["--queue", "--changed"], {
				changed: ["docs/fixture-untested.md"],
			});
			const unqueued = await launch(["--changed"], {
				changed: ["docs/fixture-untested.md"],
			});
			expect(queued.args).toEqual([
				"run",
				"--passWithNoTests",
				EMPTY_SELECTION_FILTER,
			]);
			expect(queued.args).toEqual(unqueued.args);
			const readLaunchSansArgv = (env: Record<string, string>) => {
				expect(env.NODE_COMPILE_CACHE).toBe(
					path.join(env.TMPDIR, "node-compile-cache"),
				);
				const { argv: _argv, ...recorded } = readLaunch(env);
				const rest = Object.fromEntries(
					Object.entries(env).filter(
						([k]) =>
							!(k in launchEnv({})) &&
							k !== START_MARK_ENV &&
							k !== "TMPDIR" &&
							k !== "NODE_COMPILE_CACHE" &&
							k !== MEMORY_ENV,
					),
				);
				return { launch: recorded, rest };
			};
			expect(readLaunchSansArgv(present(queued.env))).toEqual(
				readLaunchSansArgv(present(unqueued.env)),
			);
		});

		it("still queues, then runs, a selection that is not empty", async () => {
			const got = await launch(["--queue", "--changed"], {
				changed: ["docs/fixture-doc.md"],
				selects: ["a.test.ts"],
			});
			expect(got.joined).toHaveBeenCalledTimes(1);
			expect(got.gate).toHaveBeenCalled();
			expect(got.out).not.toMatch(/skips the queue/);
			expect(got.args).toEqual(["run", "--passWithNoTests", "a.test.ts"]);
		});

		it("runs only its selection where npm's argv carries a second bare -- before --queue (#2181)", async () => {
			const runs = {
				retest: ["--retest", "a.test.ts", "--", "--queue"],
				adopt: ["--adopt", "docs/fixture-doc.md", "--", "--queue"],
				changed: ["--changed", "HEAD~1", "--", "--queue"],
			};
			for (const [source, argv] of Object.entries(runs)) {
				const got = await launch(argv, {
					changed: ["docs/fixture-doc.md"],
					selects: ["a.test.ts"],
				});
				expect(got.joined, source).toHaveBeenCalledTimes(1);
				expect(got.args, source).toEqual([
					"run",
					...(source === "retest" ? ["--maxWorkers=1"] : []),
					"--passWithNoTests",
					"a.test.ts",
					"--",
				]);
			}
		});

		it("queues a run naming its own test files, the gate asked about those files", async () => {
			const gateRead = vi.fn((_command: string) => null);
			const got = await launch(["--queue", "a.test.ts", "-t", "two words"], {
				gateRead,
			});
			expect(got.joined).toHaveBeenCalledTimes(1);
			expect(gateRead).toHaveBeenCalledWith(
				"npm run test -- a.test.ts -t 'two words'",
				{ resolvedFiles: 1, wholeSlot: false },
				0,
				{ onAdmission: expect.any(Function) },
			);
			expect(got.args).toContain("a.test.ts");
		});

		it("records in its run file how the queue's gate admitted it, peak or ladder (#5366)", async () => {
			const peak: PartAdmission = {
				mode: "peak",
				kind: "named",
				sizedBy: "named",
				bucket: "1",
				p99Mb: 609,
				rungMb: 1750,
				climbMb: 0,
				samples: 683,
			};
			const ladder: PartAdmission = {
				mode: "ladder",
				cause: "thin",
				kind: "named",
				bucket: "1",
				rungMb: 3650,
				climbMb: 0,
			};
			for (const admission of [peak, ladder]) {
				const got = await launch(["--queue", "a.test.ts"], {
					gateRead: (
						_command: string,
						_weight: unknown,
						_climb: number,
						reads: GateReads,
					) => {
						reads.onAdmission?.(admission);
						return null;
					},
				});
				const runFile = JSON.parse(
					fs.readFileSync(String(present(got.env)[MEMORY_ENV]), "utf8"),
				);
				expect(runFile).toMatchObject({ mode: admission.mode, admission });
			}
		});

		it("still queues a --full run, which selects nothing to probe", async () => {
			const got = await launch([
				"--queue",
				SHARED_FLAG,
				`${FULL_FLAG}=coverage`,
			]);
			expect(got.joined).toHaveBeenCalledTimes(1);
			expect(got.out).not.toMatch(/skips the queue/);
		});

		describe("and re-checked while it waits (#1158)", () => {
			const queued = async (
				w: ReturnType<typeof world>,
				{ edges = {}, still = false } = {},
			) => {
				const { spawnFn } = spawnReturning({ code: 0 });
				const out: string[] = [];
				let polls = 0;
				const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
				try {
					await main(["--queue", "--changed"], {
						spawnFn,
						root: repo(),
						fs: fakeFs(),
						execFn: w.fn,
						loadEdges: () => edges,
						renderEdges: () => ({}),
						out: { write: (line: string) => out.push(line) },
						err: { write: () => true },
						queueDir: qdir(),
						gate: () => (polls < 2 ? { limb: "count" } : null),
						sleepFn: () => {
							polls += 1;
							if (!still) w.move();
							return Promise.resolve();
						},
					});
				} finally {
					stdout.mockRestore();
				}
				return { said: out.join(""), listings: w.listed.length };
			};

			it("runs no probe while HEAD and origin/main stand still", async () => {
				const w = world(
					{ changed: ["docs/fixture-doc.md"], selects: ["a.test.ts"] },
					{ changed: [], selects: [] },
				);
				const got = await queued(w, { still: true });
				expect(got.listings).toBe(2);
				expect(got.said).not.toMatch(/leaves the queue/);
			});

			it("leaves the queue, naming what emptied, once a move leaves the diff reaching no test", async () => {
				const w = world(
					{ changed: ["docs/fixture-doc.md"], selects: ["a.test.ts"] },
					{ changed: ["docs/fixture-untested.md"], selects: [] },
				);
				const got = await queued(w);
				expect(got.said).toMatch(
					/the diff against HEAD reaches no test file, so this run leaves the queue/,
				);
			});

			it("logs the hold a wait was polled on where its re-check fails (#4765)", async () => {
				const w = world(
					{ changed: ["docs/fixture-doc.md"], selects: ["a.test.ts"] },
					{ changed: ["docs/fixture-untested.md"], selects: [] },
				);
				const execFn = (file: string, args: string[]) => {
					if (file !== "git" && w.listed.length > 0)
						throw new Error("vitest list failed");
					return w.fn(file, args);
				};
				const queueLog = path.join(qdir(), "exits.jsonl");
				const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
				try {
					await main(["--queue", "--changed"], {
						spawnFn: spawnReturning({ code: 0 }).spawnFn,
						root: repo(),
						fs: fakeFs(),
						execFn,
						loadEdges: () => ({}),
						renderEdges: () => ({}),
						out: { write: () => true },
						err: { write: () => true },
						queueDir: qdir(),
						queueLog,
						gate: () => ({
							limb: "memory",
							mb: 5000,
							rungMb: 4000,
							climbMb: 1500,
						}),
						sleepFn: () => {
							w.move();
							return Promise.resolve();
						},
					});
				} finally {
					stdout.mockRestore();
				}
				expect(readJsonl(queueLog)).toMatchObject([
					{ reason: "refused", climbMb: 1500 },
				]);
			});

			it("skips the probe where a moved diff still touches code or a manifest reader", async () => {
				for (const [changed, edges] of [
					[["scripts/lib/x.js"], {}],
					[["docs/read.md"], { "docs/read.md": ["a.test.ts"] }],
				] as const) {
					const w = world(
						{ changed: ["docs/fixture-doc.md"], selects: ["a.test.ts"] },
						{ changed: [...changed], selects: [] },
					);
					const got = await queued(w, { edges });
					expect(got.listings).toBe(2);
					expect(got.said).not.toMatch(/leaves the queue/);
				}
			});

			it("joins the queue again, and waits for the gate, where a commit refills the selection after it left", async () => {
				const w = refillWorld();
				const { spawnFn, calls } = spawnReturning({ code: 0 });
				const joined = vi.fn();
				let polls = 0;
				const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
				try {
					await main(["--queue", "--changed"], {
						spawnFn,
						root: repo(),
						fs: fakeFs(),
						execFn: w.fn,
						loadEdges: () => ({}),
						renderEdges: () => ({}),
						out: { write: () => true },
						err: { write: () => true },
						queueDir: qdir(),
						queueFs: { ...fs, writeFileSync: joined },
						gate: () => (polls < 3 ? { limb: "count" } : null),
						sleepFn: () => {
							polls += 1;
							w.move();
							return Promise.resolve();
						},
					});
				} finally {
					stdout.mockRestore();
				}
				expect(joined).toHaveBeenCalledTimes(2);
				expect(calls).toHaveLength(1);
				expect(calls[0]?.[1]).toEqual([
					"run",
					"--passWithNoTests",
					"a.test.ts",
				]);
			});

			it("logs the leave as an empty exit, and the rejoined wait as a line of its own (#1215)", async () => {
				const w = refillWorld();
				const { spawnFn } = spawnReturning({ code: 0 });
				const queueLog = path.join(qdir(), "exits.jsonl");
				let polls = 0;
				const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
				try {
					await main(["--queue", "--changed"], {
						spawnFn,
						root: repo(),
						fs: fakeFs(),
						execFn: w.fn,
						loadEdges: () => ({}),
						renderEdges: () => ({}),
						out: { write: () => true },
						err: { write: () => true },
						queueDir: qdir(),
						queueFs: { ...fs, writeFileSync: vi.fn() },
						queueLog,
						gate: () => (polls < 3 ? { limb: "count" } : null),
						sleepFn: () => {
							polls += 1;
							w.move();
							return Promise.resolve();
						},
					});
				} finally {
					stdout.mockRestore();
				}
				expect(readJsonl(queueLog)).toMatchObject([
					{ reason: "left", empty: true, kind: "changed" },
					{ reason: "opened", empty: false, kind: "changed", slotFree: false },
				]);
			});

			it("leaves a shut queue and runs the empty selection once its diff empties mid-wait", async () => {
				const w = world(
					{ changed: ["docs/fixture-doc.md"], selects: ["a.test.ts"] },
					{ changed: ["docs/fixture-untested.md"], selects: [] },
				);
				const { spawnFn, calls } = spawnReturning({ code: 0 });
				const loadHold = vi.fn(() => Promise.resolve(true));
				const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
				try {
					await main(["--queue", "--changed"], {
						spawnFn,
						root: repo(),
						fs: fakeFs(),
						execFn: w.fn,
						loadEdges: () => ({}),
						renderEdges: () => ({}),
						out: { write: () => true },
						err: { write: () => true },
						queueDir: qdir(),
						queueFs: { ...fs, writeFileSync: vi.fn() },
						gate: () => ({ limb: "count" }),
						sleepFn: () => {
							w.move();
							return Promise.resolve();
						},
						loadHold,
					});
				} finally {
					stdout.mockRestore();
				}
				expect(loadHold).not.toHaveBeenCalled();
				expect(calls[0]?.[1]).toEqual([
					"run",
					"--passWithNoTests",
					EMPTY_SELECTION_FILTER,
				]);
			});

			it("leaves on the bare run, before the gate opens, once a push moves origin/main to a base the diff empties against (#2408)", async () => {
				const root = repo();
				fs.writeFileSync(path.join(root, "a.test.ts"), "");
				const buildEdges = () => ({ "docs/fixture-doc.md": ["a.test.ts"] });
				const w = pushWorld("origin/main");
				const { spawnFn, calls } = spawnReturning({ code: 0 });
				const loadHold = vi.fn(() => Promise.resolve(true));
				const out: string[] = [];
				let polls = 0;
				const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
				try {
					await main(["--queue", SHARED_FLAG], {
						spawnFn,
						root,
						fs: fakeFs(),
						execFn: w.fn,
						loadEdges: buildEdges,
						renderEdges: buildEdges,
						out: { write: (s: string) => out.push(s) },
						err: { write: () => true },
						queueDir: qdir(),
						queueFs: { ...fs, writeFileSync: vi.fn() },
						gate: () => (polls < 5 ? { limb: "count" } : null),
						sleepFn: () => {
							polls += 1;
							w.push();
							return Promise.resolve();
						},
						loadHold,
					});
				} finally {
					stdout.mockRestore();
				}
				expect(out.join("")).toMatch(
					/diff against pushedBase reaches no test file/,
				);
				expect(loadHold).not.toHaveBeenCalled();
				expect(calls).toEqual([]);
			});
		});
	});
});

describe("whether a filtered run is admissible (mantahostels#2146, mantahostels#2207)", () => {
	const exec = () => (_file: string, args: string[]) =>
		`${(args[0] === "diff" ? ["docs/thing.md"] : ["a.test.ts"]).join("\n")}\n`;

	const plan = (argv: string[], fresh: boolean) =>
		expandChanged(argv, {
			root: "/repo",
			bin: "/repo/node_modules/.bin/vitest",
			execFn: exec(),
			loadEdges: () => ({}),
			renderEdges: fresh ? () => ({}) : renderFails,
			err: { write: () => true },
		});

	it("is admissible where the read graph renders", () => {
		expect(plan(["--changed"], true)?.admissible).toBe(true);
	});

	it("hands the diff the selection was computed from back to the caller, and the base it diffed against (#189 §7)", () => {
		const got = present(plan(["--changed"], true));
		expect(got.changed).toEqual(["docs/thing.md"]);
		expect(got.base).toBe("HEAD");
		expect(plan(["--changed", "e".repeat(40)], true)?.base).toBe(
			"e".repeat(40),
		);
	});

	it("resolves a named ref to the sha it stood at, so a moved HEAD cannot shift the base (#189 §7)", () => {
		const sha = "f".repeat(40);
		const got = present(
			expandChanged(["--changed", "HEAD~1"], {
				root: "/repo",
				bin: "/repo/node_modules/.bin/vitest",
				execFn: (_file: string, args: string[]) => {
					if (args[0] === "rev-parse") return `${sha}\n`;
					if (args[0] === "diff") return "docs/thing.md\n";
					return "a.test.ts\n";
				},
				loadEdges: () => ({}),
				renderEdges: () => ({}),
				err: { write: () => true },
			}),
		);
		expect(got.base).toBe(sha);
	});

	it("is not where the read graph will not render (#998)", () => {
		expect(plan(["--changed"], false)?.admissible).toBe(false);
	});

	it("still is where --changed was given a ref, which is the same command", () => {
		expect(plan(["--changed", "HEAD~3"], true)?.admissible).toBe(true);
	});

	it("refuses anything narrowed past the diff, recognised flag or not", () => {
		for (const extra of [["-t", "some name"], ["--project=x"]]) {
			expect(plan(["--changed", ...extra], true)?.admissible).toBe(false);
		}
	});

	it("refuses a flag that narrows nothing, rather than maintaining a safe list", () => {
		expect(plan(["--changed", "--reporter=dot"], true)?.admissible).toBe(false);
	});

	it("renders the real read graph by default, and a tree git cannot list attests nothing", () => {
		const got = present(
			expandChanged(["--changed"], {
				root: fs.mkdtempSync(path.join(os.tmpdir(), "no-manifest-")),
				bin: "/repo/node_modules/.bin/vitest",
				execFn: exec(),
				loadEdges: () => ({}),
				err: { write: () => true },
			}),
		);
		expect(got.admissible).toBe(false);
	});

	it("selects an unedited test through an edge only the live render holds, and stays admissible (#998)", () => {
		const dir = repo();
		const git = (...a: string[]) => cp.execFileSync("git", a, { cwd: dir });
		const put = (file: string, body: string) => {
			fs.mkdirSync(path.join(dir, path.dirname(file)), { recursive: true });
			fs.writeFileSync(path.join(dir, file), body);
		};
		put("scripts/reader.test.ts", 'process.cwd(); read("docs/new.md");');
		put(EDGES_FILE, renderReadEdges(dir).text);
		git("add", "-A");
		git("commit", "-q", "-m", "base");
		expect(
			JSON.parse(fs.readFileSync(path.join(dir, EDGES_FILE), "utf8")).edges,
		).toEqual({});
		put("docs/new.md", "a neighbour's staged document\n");
		git("add", "docs/new.md");

		const got = present(
			expandChanged(["--changed"], {
				root: dir,
				bin: path.join(dir, "node_modules", ".bin", "vitest"),
				execFn: (file: string, args: string[], opts: ExecFileSyncOptions) =>
					file === "git" ? cp.execFileSync(file, args, opts) : "",
				err: { write: () => true },
			}),
		);
		expect(got.added).toEqual(["scripts/reader.test.ts"]);
		expect(got.admissible).toBe(true);
		expect(got.banner).toContain(
			"+ scripts/reader.test.ts — reads docs/new.md",
		);
	});

	it("says an empty selection has nothing to run, and owes no full run (#189 §6)", () => {
		const got = present(
			expandChanged(["--changed"], {
				root: "/repo",
				bin: "/repo/node_modules/.bin/vitest",
				execFn: () => "\n",
				loadEdges: () => ({}),
				renderEdges: () => ({}),
				err: { write: () => true },
			}),
		);
		expect(got.banner).toContain("Nothing to run.");
		expect(got.banner).not.toContain("--full=<cause>");
	});

	async function envFor(admissible: boolean | null) {
		const { spawnFn, calls } = spawnReturning({});
		const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
		await main([SHARED_FLAG, "--changed"], {
			root: repo(),
			expand:
				admissible === null
					? () => null
					: () => ({
							argv: ["a.test.ts"],
							files: ["a.test.ts"],
							own: ["a.test.ts"],
							added: [],
							admissible,
							narrowed: false,
							changed: [],
							base: null,
							banner: "selection\n",
						}),
			spawnFn,
		});
		stdout.mockRestore();
		return firstCall(calls).env;
	}

	it("carries the verdict across the spawn, which is the only way the reporter learns it", async () => {
		expect(readLaunch(await envFor(true)).admissible).toBe(true);
	});

	it("clears the flag rather than omitting it, so an outer run cannot lend it", async () => {
		const got = await underOuterLaunch({ admissible: true }, async () => [
			await envFor(false),
			await envFor(null),
		]);
		for (const env of got) expect(readLaunch(env).admissible).toBe(false);
	});
});

async function underOuterLaunch<T>(
	launch: Record<string, unknown>,
	body: () => Promise<T>,
): Promise<T> {
	stubLaunch(launch);
	return await body();
}

async function childEnv(argv: string[], extra: Record<string, unknown> = {}) {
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

describe("--isolated's env flag on the spawned child (mantahostels#2187)", () => {
	it("sets the flag on a run in the frozen worktree", async () => {
		expect(readLaunch(await childEnv(["--full=coverage"])).isolated).toBe(true);
	});

	it("clears it rather than omitting it on a shared-tree run", async () => {
		const got = await underOuterLaunch({ isolated: true }, async () => [
			await childEnv([SHARED_FLAG, "--full=coverage"]),
			await childEnv([SHARED_FLAG, "-t", "x"]),
		]);
		for (const env of got) expect(readLaunch(env).isolated).toBe(false);
	});
});

describe("--full's reason on the spawned child (mantahostels#3207)", () => {
	it("sets flag where the session typed --full itself", async () => {
		expect(
			readLaunch(await childEnv([SHARED_FLAG, "--full=coverage"])).full,
		).toBe("flag");
	});

	it("clears it rather than omitting it on a run that is not full", async () => {
		const env = await underOuterLaunch({ full: "flag" }, () =>
			childEnv([SHARED_FLAG, "-t", "x"]),
		);
		expect(readLaunch(env).full).toBeNull();
	});
});

describe("the test:changed route flag on the spawned child (mantahostels#2303)", () => {
	async function envFor(argv: string[], expand: Expand) {
		const { spawnFn, calls } = spawnReturning({});
		await main([SHARED_FLAG, ...argv], {
			root: repo(),
			expand,
			out: { write: () => true },
			spawnFn,
		});
		return firstCall(calls).env;
	}

	const planned = (admissible: boolean) => () => ({
		argv: ["a.test.ts"],
		files: ["a.test.ts"],
		own: ["a.test.ts"],
		added: [],
		admissible,
		narrowed: false,
		changed: [],
		base: null,
		banner: "selection\n",
	});

	it("sets the flag on a --changed launch that met the gate", async () => {
		const env = await envFor(["--changed"], planned(true));
		expect(readLaunch(env).viaChanged).toBe(true);
		expect(readLaunch(env).admissible).toBe(true);
	});

	it("sets it on a --changed launch that was NOT admissible", async () => {
		const env = await envFor(["--changed"], planned(false));
		expect(readLaunch(env).viaChanged).toBe(true);
		expect(readLaunch(env).admissible).toBe(false);
	});

	it("sets it where the manifest could not be read, which reads off argv alone", async () => {
		const env = await envFor(["--changed"], () => null);
		expect(readLaunch(env).viaChanged).toBe(true);
		expect(readLaunch(env).admissible).toBe(false);
	});

	it("clears it rather than omitting it on an argv carrying no --changed", async () => {
		const env = await underOuterLaunch({ viaChanged: true }, () =>
			envFor(["-t", "x"], () => null),
		);
		expect(readLaunch(env).viaChanged).toBe(false);
	});

	it("takes the ref, in either spelling, as part of the command", async () => {
		expect(
			readLaunch(await envFor(["--changed", "HEAD~1"], planned(true)))
				.viaChanged,
		).toBe(true);
		expect(
			readLaunch(await envFor(["--changed=HEAD~1"], planned(true))).viaChanged,
		).toBe(true);
	});

	it("clears it where argv narrows the run past the diff", async () => {
		expect(
			readLaunch(await envFor(["--changed", "-t", "spawn"], planned(false)))
				.viaChanged,
		).toBe(false);
		expect(
			readLaunch(
				await envFor(["--changed", "HEAD~1", "a.test.ts"], planned(false)),
			).viaChanged,
		).toBe(false);
	});
});

describe("the launch record each route hands the child (#1596)", () => {
	it("hands the child every field an explicit --changed run sets, the plan's diff and base included", async () => {
		const buildPlan = () => ({
			argv: ["a.test.ts"],
			files: ["a.test.ts"],
			own: ["a.test.ts"],
			added: [],
			admissible: true,
			changed: ["lib/a.js"],
			base: "abc123",
			banner: "selection\n",
		});
		const argv = [SHARED_FLAG, "--changed", "HEAD~1"];
		expect(readLaunch(await childEnv(argv, { expand: buildPlan }))).toEqual({
			admissible: true,
			isolated: false,
			viaChanged: true,
			touched: false,
			leftOut: null,
			boundedFrom: null,
			touchedBase: null,
			full: null,
			fullCause: null,
			argv,
			resolvedFiles: 1,
			wholeSlot: false,
			changedPaths: ["lib/a.js"],
			base: "abc123",
		});
	});

	it.each([
		["the merge-base where one resolved", true, "merge-base-sha"],
		["no base on the HEAD fallback", false, null],
	])(
		"hands a bare --changed %s, never its plan's HEAD (#3678)",
		async (_what, hasOrigin, base) => {
			const env = await childEnv([SHARED_FLAG, "--changed"], {
				execFn: fakeExec({ hasOrigin }),
				expand: () => ({
					argv: ["a.test.ts"],
					files: ["a.test.ts"],
					own: ["a.test.ts"],
					added: [],
					admissible: true,
					changed: ["lib/a.js"],
					base: "head-sha",
					banner: "selection\n",
				}),
			});
			expect(readLaunch(env)).toMatchObject({
				viaChanged: true,
				changedPaths: ["lib/a.js"],
				base,
			});
		},
	);

	it("hands the child the typed flag and its cause on a --full=<cause> run, isolated", async () => {
		const argv = ["--full=coverage"];
		expect(readLaunch(await childEnv(argv))).toEqual({
			admissible: false,
			isolated: true,
			viaChanged: false,
			touched: false,
			leftOut: null,
			boundedFrom: null,
			touchedBase: null,
			full: "flag",
			fullCause: "coverage",
			argv,
			resolvedFiles: 0,
			wholeSlot: false,
			changedPaths: null,
			base: null,
		});
	});

	it("hands the child the resolved base on a typed --full (#3646)", async () => {
		const env = await childEnv([SHARED_FLAG, "--full=coverage"], {
			execFn: fakeExec({ hasOrigin: true }),
		});
		expect(readLaunch(env)).toMatchObject({
			full: "flag",
			changedPaths: null,
			base: "merge-base-sha",
		});
	});

	it.each([
		["a small repo's", repo, false],
		["a whole-slot repo's", wholeRepo, true],
	])(
		"hands the child %s whole-suite count and slot (#2931)",
		async (_what, make, wholeSlot) => {
			const root = make();
			const yieldCpu = vi.fn();
			const env = await childEnv([SHARED_FLAG, "--full=coverage"], {
				root,
				yieldCpu,
			});
			expect(readLaunch(env)).toMatchObject({
				resolvedFiles: wholeSlot ? WHOLE_SLOT_BOUND : 0,
				wholeSlot,
			});
			expect(yieldCpu).toHaveBeenCalledTimes(wholeSlot ? 0 : 1);
		},
	);

	it("weighs a run whole, saying so on err, where its suite will not list (#2931)", async () => {
		const err: string[] = [];
		const env = await childEnv([SHARED_FLAG, "--full=coverage"], {
			err: { write: (s: string) => err.push(s) },
			execFn: (file: string, args: string[], opts: ExecFileSyncOptions) => {
				if (args[0] === "ls-files") throw new Error("index locked");
				return cp.execFileSync(file, args, opts);
			},
		});
		expect(err.join("")).toContain(
			"run-vitest: the suite could not be listed (Error: index locked) — this run is weighed whole (#2931).",
		);
		expect(readLaunch(env)).toMatchObject({
			resolvedFiles: null,
			wholeSlot: true,
		});
	});

	it("weighs a run whole where vitest will not list its suite (#2960)", async () => {
		const root = wholeRepo();
		fs.writeFileSync(
			path.join(root, "vitest.config.mjs"),
			"export default {};\n",
		);
		const err: string[] = [];
		const env = await childEnv([SHARED_FLAG, "--full=coverage"], {
			root,
			err: { write: (s: string) => err.push(s) },
			execFn: (file: string, args: string[], opts: ExecFileSyncOptions) => {
				if (args[0] === "list") throw new Error("vitest list failed");
				return cp.execFileSync(file, args, opts);
			},
		});
		expect(err.join("")).toContain(
			"run-vitest: the suite could not be listed (Error: vitest list failed) — this run is weighed whole (#2931).",
		);
		expect(readLaunch(env)).toMatchObject({
			resolvedFiles: null,
			wholeSlot: true,
		});
	});

	it("hands the child isolated and nothing else set on an --isolated run", async () => {
		const argv = ["--isolated", "-t", "x"];
		expect(readLaunch(await childEnv(argv))).toEqual({
			admissible: false,
			isolated: true,
			viaChanged: false,
			touched: false,
			leftOut: null,
			boundedFrom: null,
			touchedBase: null,
			full: null,
			fullCause: null,
			argv,
			resolvedFiles: 0,
			wholeSlot: false,
			changedPaths: null,
			base: null,
		});
	});
});

describe("the package.json bail-out, narrowed for an allow-listed key set (mantahostels#2160)", () => {
	const fullSuiteCost = /~\d+s wall run/;

	const probePath = "/tmp/wfc-vitest-probe-test.mts";

	function exec({
		changed = [] as string[],
		selects = [] as string[],
		old = {} as unknown,
		showThrows = false,
	}) {
		const calls: string[][] = [];
		const fn = (file: string, args: string[]) => {
			calls.push([file, ...args]);
			if (args[0] === "diff") return `${changed.join("\n")}\n`;
			if (args[0] === "show") {
				if (showThrows) throw new Error("fatal: path does not exist");
				return typeof old === "string" ? old : JSON.stringify(old);
			}
			return `${selects.join("\n")}\n`;
		};
		return { fn, calls };
	}

	function files(
		now: unknown,
		{ readThrows = false, writeThrows = false } = {},
	) {
		const written: Record<string, string> = {};
		const unlinked: string[] = [];
		return {
			written,
			unlinked,
			readFileSync: () => {
				if (readThrows) throw new Error("EACCES");
				return typeof now === "string" ? now : JSON.stringify(now);
			},
			writeFileSync: (file: string, content: string) => {
				if (writeThrows) throw new Error("EACCES");
				written[file] = content;
			},
			unlinkSync: (file: string) => {
				unlinked.push(file);
			},
		};
	}

	const plan = (
		io: ReturnType<typeof exec>,
		fsImpl: ReturnType<typeof files>,
		edges: Record<string, string[]> = {},
		argv: string[] = ["--changed"],
	) =>
		expandChanged(argv, {
			root: "/repo",
			bin: "/repo/node_modules/.bin/vitest",
			execFn: io.fn,
			fs: fsImpl,
			probeConfig: probePath,
			loadEdges: () => edges,
			err: { write: () => true },
		});

	const buildScriptsOnly = () => ({
		io: exec({
			changed: [PACKAGE_JSON],
			selects: ["a.test.ts"],
			old: { name: "m", scripts: { test: "old" } },
		}),
		fs: files({ name: "m", scripts: { test: "new" } }),
	});

	const withKey = (key: string, value: unknown = { added: true }) => {
		const io = exec({
			changed: [PACKAGE_JSON],
			selects: ["a.test.ts"],
			old: { name: "m" },
		});
		const fsImpl = files({ name: "m", [key]: value });
		return { got: present(plan(io, fsImpl)), io, fs: fsImpl };
	};

	const listCall = (io: ReturnType<typeof exec>) =>
		present(io.calls.find((c) => c[1] === "list"));

	it.each([
		"scripts",
		"comments",
		"name",
		"version",
		"engines",
		"type",
		"browserslist",
	])("narrows on a change to %s alone", (key) => {
		expect(withKey(key).got.narrowed).toBe(true);
	});

	it.each([
		"dependencies",
		"devDependencies",
		"overrides",
		"private",
		"packageManager",
		"bin",
	])("never narrows on a change to %s", (key) => {
		expect(withKey(key).got.narrowed).toBe(false);
	});

	it("hands the probe a --config override where every changed key is allow-listed", () => {
		const { io, fs: fsImpl } = buildScriptsOnly();
		const got = present(plan(io, fsImpl));
		expect(got.narrowed).toBe(true);
		expect(listCall(io)).toEqual([
			"/repo/node_modules/.bin/vitest",
			"list",
			"--filesOnly",
			"--config",
			probePath,
		]);
		expect(Object.keys(fsImpl.written)).toEqual([probePath]);
	});

	it("writes an override that SPREADS the real config and FILTERS its own triggers, rather than replacing them", () => {
		const { io, fs: fsImpl } = buildScriptsOnly();
		plan(io, fsImpl);
		const source = fsImpl.written[probePath];
		expect(source).toContain("...base");
		expect(source).toContain("...base.test");
		expect(source).toContain('import base from "../repo/vitest.config.ts"');
		expect(source).toContain("base.test?.forceRerunTriggers ?? fallback");
		expect(source).toContain(".filter(");
		expect(source).toContain('"**/package.json/**"');
		expect(source).toContain("{vitest,vite}.config.");
	});

	const written = (probeConfig?: string) => {
		const { io, fs: fsImpl } = buildScriptsOnly();
		expandChanged(["--changed"], {
			root: "/repo",
			bin: "/repo/node_modules/.bin/vitest",
			execFn: io.fn,
			fs: fsImpl,
			...(probeConfig ? { probeConfig } : {}),
			loadEdges: () => ({}),
			err: { write: () => true },
		});
		return fsImpl.written;
	};

	it("falls back to vitest's own default triggers, dropping only the package.json glob", () => {
		const source = written(probePath)[probePath];
		expect(source).toContain(
			'const fallback = ["**/package.json/**","**/{vitest,vite}.config.*/**"];',
		);
		expect(source).toContain('const drop = "**/package.json/**";');
	});

	it("imports the real config by a specifier that resolves from wherever the scratch file sits", () => {
		expect(written("/tmp/x/probe.mts")["/tmp/x/probe.mts"]).toContain(
			'"../../repo/vitest.config.ts"',
		);
		expect(written("/repo/probe.mts")["/repo/probe.mts"]).toContain(
			'"./vitest.config.ts"',
		);
	});

	it("scopes the scratch file to this process, like the in-flight file", () => {
		expect(Object.keys(written())).toEqual([
			path.join(os.tmpdir(), `wfc-vitest-probe-${process.pid}.mts`),
		]);
	});

	it("removes the scratch file once the probe has answered", () => {
		const { io, fs: fsImpl } = buildScriptsOnly();
		plan(io, fsImpl);
		expect(fsImpl.unlinked).toEqual([probePath]);
	});

	it("removes it even where the probe throws", () => {
		const io = exec({
			changed: [PACKAGE_JSON],
			old: { scripts: { test: "old" } },
		});
		const fsImpl = files({ scripts: { test: "new" } });
		const throwing = {
			fn: (file: string, args: string[]) => {
				if (args[0] === "list") throw new Error("boom");
				return io.fn(file, args);
			},
			calls: io.calls,
		};
		expect(() => plan(throwing, fsImpl)).toThrow("boom");
		expect(fsImpl.unlinked).toEqual([probePath]);
	});

	for (const key of ["dependencies", "devDependencies", "overrides"])
		it(`still selects the whole suite where the diff touches ${key}`, () => {
			const { got, fs: fsImpl } = withKey(key, { left: "1.0.0" });
			expect(got.narrowed).toBe(false);
			expect(fsImpl.written[probePath]).not.toContain("forceRerunTriggers");
		});

	it("still selects the whole suite for a key nobody has allow-listed", () => {
		const { got, fs: fsImpl } = withKey("workspaces", ["packages/*"]);
		expect(got.narrowed).toBe(false);
		expect(fsImpl.written[probePath]).not.toContain("forceRerunTriggers");
	});

	it("counts a REMOVED key as changed, not only an added or edited one", () => {
		const io = exec({
			changed: [PACKAGE_JSON],
			old: { name: "m", dependencies: { left: "1.0.0" } },
		});
		expect(plan(io, files({ name: "m" }))?.narrowed).toBe(false);
	});

	it("narrows on an allow-listed key edited alongside an unrelated file", () => {
		const io = exec({
			changed: [PACKAGE_JSON, "docs/fixture-doc.md"],
			selects: ["a.test.ts"],
			old: { comments: { a: "old" } },
		});
		expect(plan(io, files({ comments: { a: "new" } }))?.narrowed).toBe(true);
	});

	it("narrows a whitespace- or key-order-only edit: no parsed key actually changed", () => {
		const io = exec({
			changed: [PACKAGE_JSON],
			selects: ["a.test.ts"],
			old: { name: "m", scripts: { test: "x" } },
		});
		expect(
			plan(io, files({ scripts: { test: "x" }, name: "m" }))?.narrowed,
		).toBe(true);
	});

	it("never lets the probe's --config reach the real `vitest run` invocation", () => {
		const { io, fs: fsImpl } = buildScriptsOnly();
		const got = present(plan(io, fsImpl));
		expect(got.narrowed).toBe(true);
		expect(got.argv).not.toContain("--config");
		expect(got.argv).not.toContain(probePath);
	});

	it("fails closed where the old side cannot be read", () => {
		const io = exec({
			changed: [PACKAGE_JSON],
			old: {},
			showThrows: true,
		});
		expect(plan(io, files({ scripts: {} }))?.narrowed).toBe(false);
	});

	it("fails closed where the working tree cannot be read", () => {
		const io = exec({ changed: [PACKAGE_JSON], old: { scripts: {} } });
		expect(
			plan(io, files({ scripts: {} }, { readThrows: true }))?.narrowed,
		).toBe(false);
	});

	for (const [side, io, fsImpl] of [
		[
			"old",
			exec({ changed: [PACKAGE_JSON], old: "{ not json" }),
			files({ scripts: {} }),
		],
		[
			"new",
			exec({ changed: [PACKAGE_JSON], old: { scripts: {} } }),
			files("{ not json"),
		],
	] as [string, ReturnType<typeof exec>, ReturnType<typeof files>][])
		it(`fails closed where the ${side} side will not parse`, () => {
			expect(plan(io, fsImpl)?.narrowed).toBe(false);
		});

	it("fails closed where the scratch config cannot be written, asking vitest nothing", () => {
		const io = exec({
			changed: [PACKAGE_JSON],
			selects: ["a.test.ts"],
			old: { scripts: { test: "old" } },
		});
		expect(() =>
			plan(io, files({ scripts: { test: "new" } }, { writeThrows: true })),
		).toThrow("--changed could not be expanded");
		expect(io.calls.some((c) => c[1] === "list")).toBe(false);
	});

	it("asks git nothing about package.json where the diff does not touch it", () => {
		const io = exec({
			changed: ["docs/fixture-doc.md"],
			selects: ["a.test.ts"],
		});
		const fsImpl = files({});
		const got = present(plan(io, fsImpl));
		expect(got.narrowed).toBe(false);
		expect(io.calls.some((c) => c[1] === "show")).toBe(false);
		expect(fsImpl.written[probePath]).not.toContain("forceRerunTriggers");
	});

	it("reads the old side at the ref --changed was given", () => {
		const io = exec({
			changed: [PACKAGE_JSON],
			old: { scripts: { test: "old" } },
		});
		plan(io, files({ scripts: { test: "new" } }), {}, ["--changed", "HEAD~3"]);
		expect(io.calls.find((c) => c[1] === "show")).toEqual([
			"git",
			"show",
			`HEAD~3:${PACKAGE_JSON}`,
		]);
	});

	it("keeps the read-edge union, which is what makes narrowing on `scripts` safe", () => {
		const io = exec({
			changed: [PACKAGE_JSON],
			selects: ["a.test.ts"],
			old: { scripts: { test: "old" } },
		});
		const got = present(
			plan(io, files({ scripts: { test: "new" } }), {
				[PACKAGE_JSON]: ["gate.test.ts"],
			}),
		);
		expect(got.narrowed).toBe(true);
		expect(got.added).toEqual(["gate.test.ts"]);
		expect(got.files).toEqual(["a.test.ts", "gate.test.ts"]);
	});

	it("finds package.json readers in the LIVE manifest, which is the other half of why `scripts` is safe to narrow on", () => {
		const edges = JSON.parse(
			fs.readFileSync(
				path.join(REPO_ROOT, "docs/test-read-edges.json"),
				"utf8",
			),
		).edges;
		expect(edges[PACKAGE_JSON]?.length).toBeGreaterThan(0);
	});

	describe("what the banner claims", () => {
		it("drops the whole-suite claim on a run that was narrowed", () => {
			const { io, fs: fsImpl } = buildScriptsOnly();
			const got = present(plan(io, fsImpl));
			expect(got.banner).not.toContain("selects effectively the");
			expect(got.banner).not.toMatch(fullSuiteCost);
			expect(got.banner).toContain("allow-list");
		});

		it("keeps it on a run that was not", () => {
			const { got } = withKey("dependencies", { left: "1.0.0" });
			expect(got.banner).toContain("selects effectively the");
			expect(got.banner).toMatch(fullSuiteCost);
		});
	});
});

const listingOf = (lines: string[], failed: boolean, message: string) => {
	if (failed) throw new Error(message);
	return lines.length > 0 ? `${lines.join("\n")}\n` : "\n";
};

type Answer = (args: string[], opts: ExecFileSyncOptions) => string;

const execAnswering =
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

function fakeExec({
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

const isolatedDir = (made: ReturnType<typeof createIsolated>) => {
	if (made.dir === null) throw new Error(made.error);
	return made.dir;
};

describe("`--isolated`, which runs against a frozen tree (mantahostels#2169)", () => {
	const isolatedFlag = "--isolated";
	const worktreeDir = path.join(".claude", "worktrees");

	const repoWithDepsTemplate = defineTemplate((dir) => {
		const hooks = path.join(dir, "no-hooks");
		fs.mkdirSync(hooks);
		const repoDir = path.join(dir, "repo");
		initGitRepo(repoDir, hooks);
		const bin = path.join(repoDir, "node_modules", ".bin");
		fs.mkdirSync(bin, { recursive: true });
		fs.writeFileSync(path.join(bin, "vitest"), "#!\n");
	});

	function repoWithDeps() {
		const instance = mkScratchDir("runvitest-deps-");
		dirs.push(instance);
		repoWithDepsTemplate.instantiate(instance);
		return path.join(instance, "repo");
	}

	function buildLedgerOf(written: string[] | null, locks: ReadLock[] = []) {
		return {
			readWritesBy: () => written,
			readLocks: () => locks,
			subjectPath: (p: string) => p,
		};
	}

	const buildLiveLock = (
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

	const worktreeOf = (dir: string, pid: number) =>
		path.join(dir, worktreeDir, `isolated-${pid}`);

	describe("the worktree it runs in", () => {
		it("is detached at HEAD, spawns vitest there, and has every shared artefact linked in", async () => {
			const dir = repoWithDeps();
			const seen: { cwd?: string; existed?: boolean } = {};
			const out = sink();
			const err = sink();
			const code = await main(["--full=coverage"], {
				root: dir,
				pid: 4242,
				ledger: buildLedgerOf([]),
				out,
				err,
				fs: fakeFs(),
				spawnFn: (_bin: string, _args: string[], opts: { cwd: string }) => {
					seen.cwd = opts.cwd;
					seen.existed = fs.existsSync(
						path.join(opts.cwd, "node_modules", ".bin", "vitest"),
					);
					return fakeChild({ code: 0 });
				},
			});

			expect(code).toBe(0);
			expect(seen.cwd).toBe(worktreeOf(dir, 4242));
			expect(seen.existed).toBe(true);
			const head = cp
				.execFileSync("git", ["rev-parse", "HEAD"], {
					cwd: dir,
					encoding: "utf8",
				})
				.trim();
			expect(out.text.join("")).toContain(head);
		});

		it("is removed on the red path as well as the green", async () => {
			for (const code of [0, 1]) {
				const dir = repoWithDeps();
				const exit = await main(["--full=coverage"], {
					root: dir,
					pid: 4243,
					ledger: buildLedgerOf([]),
					out: sink(),
					err: sink(),
					fs: fakeFs(),
					spawnFn: () => fakeChild({ code }),
				});
				expect(exit).toBe(code);
				expect(fs.existsSync(worktreeOf(dir, 4243))).toBe(false);
				const list = cp.execFileSync("git", ["worktree", "list"], {
					cwd: dir,
					encoding: "utf8",
				});
				expect(list).not.toContain("isolated-4243");
			}
		});

		it("leaves the canonical checkout's node_modules intact", () => {
			const dir = repoWithDeps();
			const made = isolatedDir(createIsolated(dir, { pid: 4244 }));
			removeIsolated(dir, made, { err: sink() });
			expect(
				fs.existsSync(path.join(dir, "node_modules", ".bin", "vitest")),
			).toBe(true);
			expect(fs.existsSync(made)).toBe(false);
		});

		it("checks a snapshot out into its own index, not the one a git hook exports (#5889)", () => {
			const dir = repoWithDeps();
			fs.writeFileSync(path.join(dir, "stray"), "untracked\n");
			const tree = gitTrimmedIn(dir, "write-tree");
			gitIn(dir, "add", "stray");
			const snapshot = gitTrimmedIn(dir, "write-tree");
			gitIn(dir, "rm", "-q", "--cached", "stray");
			vi.stubEnv("GIT_INDEX_FILE", path.join(dir, ".git", "index"));
			const made = createIsolated(dir, { pid: 4271, tree: snapshot });
			vi.stubEnv("GIT_INDEX_FILE", undefined);
			expect(made.error).toBe(null);
			if (made.dir === null) return;
			removeIsolated(dir, made.dir, { err: sink() });
			expect(gitTrimmedIn(dir, "write-tree")).toBe(tree);
		});

		it("adds a HEAD worktree without checking it out into the index a git hook exports (#5934)", () => {
			const dir = repoWithDeps();
			fs.writeFileSync(path.join(dir, "stray"), "staged\n");
			gitIn(dir, "add", "stray");
			const staged = gitTrimmedIn(dir, "write-tree");
			vi.stubEnv("GIT_INDEX_FILE", path.join(dir, ".git", "index"));
			const made = createIsolated(dir, { pid: 4272 });
			vi.stubEnv("GIT_INDEX_FILE", undefined);
			expect(made.error).toBe(null);
			if (made.dir === null) return;
			removeIsolated(dir, made.dir, { err: sink() });
			expect(gitTrimmedIn(dir, "write-tree")).toBe(staged);
		});

		function declaring(dir: string, links: string[], onDisk: string[]) {
			fs.mkdirSync(path.join(dir, ".claude"), { recursive: true });
			fs.writeFileSync(
				path.join(dir, ".claude/workflow-core.json"),
				JSON.stringify({ worktreeLinks: links }),
			);
			gitIn(dir, "add", "-f", ".claude/workflow-core.json");
			gitIn(dir, "commit", "-qm", "links");
			for (const rel of onDisk) {
				fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
				fs.writeFileSync(path.join(dir, rel), "canonical\n");
			}
		}

		it("links a declared path the checkout has, makes nothing for one it lacks, and keeps the worktree's own copy of one HEAD tracks (#1767)", () => {
			const dir = repoWithDeps();
			fs.writeFileSync(path.join(dir, "tracked.txt"), "committed\n");
			gitIn(dir, "add", "tracked.txt");
			declaring(dir, [".env", "absent/x", "tracked.txt"], [".env"]);
			fs.writeFileSync(path.join(dir, "tracked.txt"), "unsaved\n");
			const made = createIsolated(dir, { pid: 4266 });
			expect(made.error).toBe(null);
			if (made.dir === null) return;
			expect(fs.lstatSync(path.join(made.dir, ".env")).isSymbolicLink()).toBe(
				true,
			);
			expect(fs.existsSync(path.join(made.dir, "absent"))).toBe(false);
			expect(fs.readFileSync(path.join(made.dir, "tracked.txt"), "utf8")).toBe(
				"committed\n",
			);
			removeIsolated(dir, made.dir, { err: sink() });
			expect(fs.readFileSync(path.join(dir, ".env"), "utf8")).toBe(
				"canonical\n",
			);
			expect(fs.existsSync(made.dir)).toBe(false);
		});

		it("links and unlinks a declared directory written with a trailing slash as the #1767 case links one written without (#5769)", () => {
			const dir = repoWithDeps();
			declaring(dir, ["./.cache/shared/"], [".cache/shared/x"]);
			const made = createIsolated(dir, { pid: 4269 });
			expect(made.error).toBe(null);
			if (made.dir === null) return;
			const link = path.join(made.dir, ".cache/shared");
			expect(fs.lstatSync(link).isSymbolicLink()).toBe(true);
			unlinkArtefacts(made.dir);
			expect(fs.existsSync(link)).toBe(false);
			removeIsolated(dir, made.dir, { err: sink() });
			expect(fs.readFileSync(path.join(dir, ".cache/shared/x"), "utf8")).toBe(
				"canonical\n",
			);
			expect(fs.existsSync(made.dir)).toBe(false);
		});

		it.each([["node_modules"], ["node_modules/"]])(
			"makes the worktree where %s is declared, linking the shared artefact once (#5769)",
			(entry) => {
				const dir = repoWithDeps();
				declaring(dir, [entry], []);
				const made = createIsolated(dir, { pid: 4270, err: sink() });
				expect(made.error).toBe(null);
				if (made.dir === null) return;
				expect(
					fs.lstatSync(path.join(made.dir, "node_modules")).isSymbolicLink(),
				).toBe(true);
				removeIsolated(dir, made.dir, { err: sink() });
			},
		);

		it("unlinks no declared path that resolves through another link, so the canonical link it names survives teardown (#1767)", () => {
			const dir = repoWithDeps();
			declaring(dir, ["venv"], ["venv/bin/python3.12"]);
			const python = path.join(dir, "venv/bin/python");
			fs.symlinkSync("python3.12", python);
			const made = createIsolated(dir, { pid: 4267 });
			expect(made.error).toBe(null);
			if (made.dir === null) return;
			fs.writeFileSync(
				path.join(made.dir, ".claude/workflow-core.json"),
				JSON.stringify({ worktreeLinks: ["venv/bin/python", "venv"] }),
			);
			removeIsolated(dir, made.dir, { err: sink() });
			expect(fs.lstatSync(python).isSymbolicLink()).toBe(true);
			expect(fs.existsSync(made.dir)).toBe(false);
		});

		it("refuses a worktree where HEAD tracks a path under a shared artefact, rather than running without it", () => {
			const dir = repoWithDeps();
			fs.mkdirSync(path.join(dir, "node_modules"), { recursive: true });
			fs.writeFileSync(path.join(dir, "node_modules", "pinned.js"), "\n");
			gitIn(dir, "add", "-f", "node_modules/pinned.js");
			gitIn(dir, "commit", "-qm", "pinned");
			const made = createIsolated(dir, { pid: 4268, err: sink() });
			expect(made.error).toContain("could not link node_modules");
			expect(fs.existsSync(worktreeOf(dir, 4268))).toBe(false);
		});
	});

	describe("the certificate it records", () => {
		it("is rooted at the canonical checkout, not the worktree", () => {
			const dir = repoWithDeps();
			const made = isolatedDir(createIsolated(dir, { pid: 4245 }));
			expect(repoRoot(made)).toBe(dir);
			expect(repoRoot(made)).not.toBe(made);
			removeIsolated(dir, made, { err: sink() });
		});

		it("reads headMovedDuringRun false while a neighbour commits", () => {
			const dir = repoWithDeps();
			const made = isolatedDir(createIsolated(dir, { pid: 4246 }));

			const before = readTreeSnapshot(made);
			const beforeShared = readTreeSnapshot(dir);
			gitIn(dir, "commit", "-q", "--allow-empty", "-m", "a neighbour's commit");

			const isolated = markerFrom(
				before,
				present(readTreeSnapshot(made)),
				drift(before, readTreeSnapshot(made)),
			);
			const shared = markerFrom(
				beforeShared,
				present(readTreeSnapshot(dir)),
				drift(beforeShared, readTreeSnapshot(dir)),
			);

			expect(isolated.headMovedDuringRun).toBe(false);
			expect(shared.headMovedDuringRun).toBe(true);
			expect(isolated.sha).not.toBe(shared.sha);
			removeIsolated(dir, made, { err: sink() });
		});

		it("hands the child the worktree's own globalSetup, not the canonical one", async () => {
			const dir = repoWithDeps();
			fs.mkdirSync(path.join(dir, "scripts"), { recursive: true });
			fs.writeFileSync(path.join(dir, "scripts", "vitest-tree-watch.ts"), "");
			gitIn(dir, "add", "scripts/vitest-tree-watch.ts");
			gitIn(dir, "commit", "-q", "-m", "watch");

			const seen: { cwd?: string; bin?: string } = {};
			await main(["--full=coverage"], {
				root: dir,
				pid: 4260,
				ledger: buildLedgerOf([]),
				out: sink(),
				err: sink(),
				fs: fakeFs(),
				spawnFn: (bin: string, _a: string[], opts: { cwd: string }) => {
					seen.cwd = opts.cwd;
					seen.bin = bin;
					const watch = path.join(opts.cwd, "scripts", "vitest-tree-watch.ts");
					expect(fs.existsSync(watch)).toBe(true);
					expect(path.resolve(path.dirname(watch), "..")).toBe(opts.cwd);
					return fakeChild({ code: 0 });
				},
			});

			expect(seen.cwd).toBe(worktreeOf(dir, 4260));
			expect(seen.bin).toBe(
				path.join(worktreeOf(dir, 4260), "node_modules", ".bin", "vitest"),
			);
		});

		it("names the sha it is frozen at, not the tip a neighbour just moved", async () => {
			const dir = repoWithDeps();
			const out = sink();
			const frozen = gitTrimmedIn(dir, "rev-parse", "HEAD");
			const realExec = cp.execFileSync;
			await main(["--full=coverage"], {
				root: dir,
				pid: 4261,
				ledger: buildLedgerOf([]),
				out,
				err: sink(),
				fs: fakeFs(),
				execFn: (file: string, args: string[], opts: object) => {
					const result = realExec(file, args, opts);
					if (args[0] === "worktree" && args[1] === "add")
						gitIn(dir, "commit", "-q", "--allow-empty", "-m", "neighbour");
					return result;
				},
				spawnFn: () => fakeChild({ code: 0 }),
			});
			const moved = gitTrimmedIn(dir, "rev-parse", "HEAD");
			expect(moved).not.toBe(frozen);
			expect(out.text.join("")).toContain(frozen);
			expect(out.text.join("")).not.toContain(moved);
		});
	});

	describe("the dirty-tree refusal", () => {
		it("names this session's own uncommitted files and runs nothing", async () => {
			const dir = repoWithDeps();
			fs.writeFileSync(path.join(dir, "kept.txt"), "one\n");
			cp.execFileSync("git", ["add", "kept.txt"], { cwd: dir });
			cp.execFileSync("git", ["commit", "-q", "-m", "kept"], { cwd: dir });
			fs.writeFileSync(path.join(dir, "kept.txt"), "two\n");

			let spawned = false;
			const err = sink();
			const code = await main(["--full=coverage"], {
				root: dir,
				pid: 4247,
				sessionId: "mine",
				ledger: buildLedgerOf(["kept.txt"]),
				out: sink(),
				err,
				fs: fakeFs(),
				spawnFn: () => {
					spawned = true;
					return fakeChild({ code: 0 });
				},
			});

			expect(code).toBe(1);
			expect(spawned).toBe(false);
			expect(err.text.join("")).toContain("kept.txt");
			expect(err.text.join("")).toContain("REFUSED");
			expect(fs.existsSync(worktreeOf(dir, 4247))).toBe(false);
		});

		it("only warns about dirt this session did not make, and runs", async () => {
			const dir = repoWithDeps();
			fs.writeFileSync(path.join(dir, "theirs.txt"), "one\n");
			cp.execFileSync("git", ["add", "theirs.txt"], { cwd: dir });
			cp.execFileSync("git", ["commit", "-q", "-m", "theirs"], { cwd: dir });
			fs.writeFileSync(path.join(dir, "theirs.txt"), "two\n");

			let spawned = false;
			const err = sink();
			const code = await main(["--full=coverage"], {
				root: dir,
				pid: 4248,
				sessionId: "mine",
				ledger: buildLedgerOf(["something-else.ts"]),
				out: sink(),
				err,
				fs: fakeFs(),
				spawnFn: () => {
					spawned = true;
					return fakeChild({ code: 0 });
				},
			});

			expect(code).toBe(0);
			expect(spawned).toBe(true);
			expect(err.text.join("")).toContain("not attributable");
		});

		it("refuses over a file this session CREATED and never committed, naming it", async () => {
			const dir = repoWithDeps();
			fs.writeFileSync(path.join(dir, "brand-new.test.ts"), "//\n");

			let spawned = false;
			const err = sink();
			const code = await main(["--full=coverage"], {
				root: dir,
				pid: 4263,
				sessionId: "mine",
				ledger: buildLedgerOf(["brand-new.test.ts"]),
				out: sink(),
				err,
				fs: fakeFs(),
				spawnFn: () => {
					spawned = true;
					return fakeChild({ code: 0 });
				},
			});

			expect(code).toBe(1);
			expect(spawned).toBe(false);
			expect(err.text.join("")).toContain("brand-new.test.ts");
		});

		it("still ignores untracked scratch this session never wrote", async () => {
			const dir = repoWithDeps();
			fs.writeFileSync(path.join(dir, "someone-elses-scratch.md"), "x\n");
			let spawned = false;
			const code = await main(["--full=coverage"], {
				root: dir,
				pid: 4264,
				sessionId: "mine",
				ledger: buildLedgerOf(["unrelated.ts"]),
				out: sink(),
				err: sink(),
				fs: fakeFs(),
				spawnFn: () => {
					spawned = true;
					return fakeChild({ code: 0 });
				},
			});
			expect(code).toBe(0);
			expect(spawned).toBe(true);
		});

		it("refuses rather than guessing when git will not answer", async () => {
			const err = sink();
			let spawned = false;
			const code = await main(["--full=coverage"], {
				root: repoWithDeps(),
				pid: 4249,
				execFn: () => {
					throw new Error("no git here");
				},
				out: sink(),
				err,
				fs: fakeFs(),
				spawnFn: () => {
					spawned = true;
					return fakeChild({ code: 0 });
				},
			});
			expect(code).toBe(1);
			expect(spawned).toBe(false);
			expect(err.text.join("")).toContain("REFUSED");
		});
	});

	describe("attribution", () => {
		it("bills nothing to a session that cannot be named", () => {
			expect(
				attributeDirty(["a", "b"], { ledger: buildLedgerOf(null) }),
			).toEqual({
				mine: [],
				theirs: ["a", "b"],
				quoted: [],
			});
		});

		it("bills every uncommitted path of a session's own worktree, the ledger aside (#3786)", () => {
			const own = {
				sessionId: "mine",
				ledger: buildLedgerOf([]),
				untracked: ["scratch.txt"],
				ownTree: true,
			};
			expect(attributeDirty(["bash-written.ts"], own)).toEqual({
				mine: ["bash-written.ts", "scratch.txt"],
				theirs: [],
				quoted: [],
			});
			expect(
				attributeDirty(["bash-written.ts"], { ...own, sessionId: null }).mine,
			).toEqual([]);
		});

		it("subtracts a path a live neighbour holds", () => {
			const lock = buildLiveLock("shared.ts");
			expect(
				attributeDirty(["shared.ts", "solo.ts"], {
					sessionId: "mine",
					ledger: buildLedgerOf(["shared.ts", "solo.ts"], [lock]),
				}),
			).toEqual({ mine: ["solo.ts"], theirs: ["shared.ts"], quoted: [] });
		});

		it("subtracts no path a live neighbour holds in another tree (#4457)", () => {
			const lock = buildLiveLock("shared.ts", { tree: "/elsewhere" });
			expect(
				attributeDirty(["shared.ts"], {
					sessionId: "mine",
					tree: "/here",
					ledger: buildLedgerOf(["shared.ts"], [lock]),
				}),
			).toEqual({ mine: ["shared.ts"], theirs: [], quoted: [] });
		});

		it("subtracts a path whose own hunks have all landed, and nothing where that read throws (#2539)", () => {
			const landed = {
				...buildLedgerOf(["landed.ts", "pending.ts"]),
				readLandedBy: () => new Set(["landed.ts"]),
			};
			expect(
				attributeDirty(["landed.ts", "pending.ts", "never.ts"], {
					sessionId: "mine",
					ledger: landed,
				}),
			).toEqual({
				mine: ["pending.ts"],
				theirs: ["landed.ts", "never.ts"],
				quoted: [],
			});

			const unread = {
				...buildLedgerOf(["landed.ts"]),
				readLandedBy: () => {
					throw new Error("store unreadable");
				},
			};
			expect(
				attributeDirty(["landed.ts"], { sessionId: "mine", ledger: unread })
					.mine,
			).toEqual(["landed.ts"]);
		});

		it("bills a credited Bash-route code write to `mine` (mantahostels#2778)", () => {
			const home = fs.realpathSync(
				fs.mkdtempSync(path.join(os.tmpdir(), "runvitest-credit-")),
			);
			dirs.push(home);
			const projectDir = path.join(home, "repo");
			fs.mkdirSync(projectDir, { recursive: true });
			const env = {
				...process.env,
				CLAUDE_PROJECT_DIR: projectDir,
				CLAUDE_CONFIG_DIR: path.join(home, ".claude"),
			};
			const credited = runInProcess(
				path.join(__dirname, "guard-dispatch.js"),
				[],
				{
					cwd: projectDir,
					env,
					stdin: JSON.stringify({
						session_id: "bash-session",
						hook_event_name: "PreToolUse",
						tool_name: "Bash",
						tool_input: { command: "echo x > scripts/bash-written.ts" },
					}),
				},
			);
			expect(credited.status).toBe(0);
			expect(credited.stdout).toBe("");
			vi.stubEnv("CLAUDE_PROJECT_DIR", projectDir);
			vi.stubEnv("CLAUDE_CONFIG_DIR", path.join(home, ".claude"));
			expect(
				attributeDirty(["scripts/bash-written.ts", "scripts/never.ts"], {
					sessionId: "bash-session",
				}),
			).toEqual({
				mine: ["scripts/bash-written.ts"],
				theirs: ["scripts/never.ts"],
				quoted: [],
			});
		});

		describe("a staged rename (#1791)", () => {
			it("bills the source with a destination this session wrote", () => {
				expect(
					attributeDirty(["new.ts", "old.ts", "gone.ts"], {
						sessionId: "mine",
						ledger: buildLedgerOf(["new.ts"]),
						renames: [{ path: "new.ts", source: "old.ts" }],
					}),
				).toEqual({
					mine: ["new.ts", "old.ts"],
					theirs: ["gone.ts"],
					quoted: [],
				});
			});

			it("bills the destination with a source this session's Bash deleted", () => {
				expect(
					attributeDirty(["new.ts", "old.ts"], {
						sessionId: "mine",
						ledger: {
							...buildLedgerOf([]),
							readSelectsBy: () => [{ path: "old.ts", at: 2000 }],
						},
						renames: [{ path: "new.ts", source: "old.ts" }],
						committedAt: () => 1000,
					}),
				).toEqual({
					mine: ["new.ts", "old.ts"],
					theirs: [],
					quoted: ["old.ts"],
				});
			});

			it("leaves the source theirs where the destination is not this session's", () => {
				expect(
					attributeDirty(["new.ts", "old.ts", "w.ts"], {
						sessionId: "mine",
						ledger: buildLedgerOf(["w.ts"]),
						renames: [{ path: "new.ts", source: "old.ts" }],
					}),
				).toEqual({ mine: ["w.ts"], theirs: ["new.ts", "old.ts"], quoted: [] });
			});
		});

		describe("a quoted path (#1220)", () => {
			const buildQuotes = (entries: { path: string; at: number }[]) => ({
				...buildLedgerOf([]),
				readSelectsBy: () => entries,
			});

			it("is mine where quoted after its last commit, and named as quoted", () => {
				expect(
					attributeDirty(["q.ts", "other.ts"], {
						sessionId: "mine",
						ledger: buildQuotes([{ path: "q.ts", at: 2000 }]),
						committedAt: () => 1000,
					}),
				).toEqual({ mine: ["q.ts"], theirs: ["other.ts"], quoted: ["q.ts"] });
			});

			it("is theirs where quoted before its last commit", () => {
				expect(
					attributeDirty(["q.ts"], {
						sessionId: "mine",
						ledger: buildQuotes([{ path: "q.ts", at: 500 }]),
						committedAt: () => 1000,
					}),
				).toEqual({ mine: [], theirs: ["q.ts"], quoted: [] });
			});

			it("counts for nothing without committedAt, the --isolated refusal's call", () => {
				expect(
					attributeDirty(["q.ts"], {
						sessionId: "mine",
						ledger: buildQuotes([{ path: "q.ts", at: 2000 }]),
					}),
				).toEqual({ mine: [], theirs: ["q.ts"], quoted: [] });
			});

			it("is theirs where a live neighbour holds it", () => {
				const lock = buildLiveLock("q.ts");
				expect(
					attributeDirty(["q.ts"], {
						sessionId: "mine",
						ledger: {
							...buildQuotes([{ path: "q.ts", at: 2000 }]),
							readLocks: () => [lock],
						},
						committedAt: () => 0,
					}),
				).toEqual({ mine: [], theirs: ["q.ts"], quoted: [] });
			});

			it("asks committedAt only of a dirty path the write ledger lacks", () => {
				const asked: string[] = [];
				attributeDirty(["q.ts", "w.ts"], {
					sessionId: "mine",
					ledger: {
						...buildQuotes([
							{ path: "q.ts", at: 1 },
							{ path: "w.ts", at: 1 },
							{ path: "clean.ts", at: 1 },
						]),
						readWritesBy: () => ["w.ts"],
					},
					committedAt: (p: string) => {
						asked.push(p);
						return 0;
					},
				});
				expect(asked).toEqual(["q.ts"]);
			});
		});
	});

	describe("argv shapes that would defeat the freeze", () => {
		it("refuses a bare --changed, which selects nothing at HEAD", async () => {
			let spawned = false;
			const err = sink();
			const code = await main([isolatedFlag, "--changed"], {
				root: repoWithDeps(),
				pid: 4262,
				ledger: buildLedgerOf([]),
				out: sink(),
				err,
				fs: fakeFs(),
				spawnFn: () => {
					spawned = true;
					return fakeChild({ code: 0 });
				},
			});
			expect(code).toBe(1);
			expect(spawned).toBe(false);
			expect(err.text.join("")).toContain("REFUSED");
		});

		async function launched(argv: (dir: string) => string[]) {
			const dir = repoWithDeps();
			let spawned = false;
			const err = sink();
			const code = await main([isolatedFlag, ...argv(dir)], {
				root: dir,
				pid: 4263,
				ledger: buildLedgerOf([]),
				out: sink(),
				err,
				fs: fakeFs(),
				spawnFn: () => {
					spawned = true;
					return fakeChild({ code: 0 });
				},
			});
			return { code, spawned, said: err.text.join("") };
		}

		it("allows --changed with a ref, which still diffs", async () => {
			for (const argv of [["--changed", "HEAD"], ["--changed=HEAD"]]) {
				const run = await launched(() => argv);
				expect(run.said).not.toContain("REFUSED");
				expect(run.spawned).toBe(true);
			}
		});

		it("refuses an absolute path into the canonical checkout, naming it", async () => {
			let file = "";
			const run = await launched((dir) => {
				file = path.join(dir, "scripts/a.test.ts");
				return [file];
			});
			expect(run.code).toBe(1);
			expect(run.spawned).toBe(false);
			expect(run.said).toContain("REFUSED");
			expect(run.said).toContain(file);
		});

		it("leaves a relative path and an absolute one outside the repo alone", async () => {
			const run = await launched(() => [
				"scripts/a.test.ts",
				"/elsewhere/b.test.ts",
			]);
			expect(run.said).not.toContain("REFUSED");
			expect(run.spawned).toBe(true);
		});
	});

	describe("the leftover sweep", () => {
		it("removes a worktree whose process is gone and spares one still running", () => {
			const dir = repoWithDeps();
			const gone = isolatedDir(createIsolated(dir, { pid: 4250 }));
			const live = isolatedDir(createIsolated(dir, { pid: 4251 }));

			const removed = sweepIsolated(dir, {
				err: sink(),
				alive: (pid: number) => pid === 4251,
			});

			expect(removed).toEqual(["isolated-4250"]);
			expect(fs.existsSync(gone)).toBe(false);
			expect(fs.existsSync(live)).toBe(true);
			removeIsolated(dir, live, { err: sink() });
		});

		it("clears debris named for THIS process's own pid", () => {
			const dir = repoWithDeps();
			const own = isolatedDir(createIsolated(dir, { pid: process.pid }));

			const removed = sweepIsolated(dir, { err: sink() });

			expect(removed).toEqual([`isolated-${process.pid}`]);
			expect(fs.existsSync(own)).toBe(false);
		});

		it("drops the git record of a worktree whose directory is gone", () => {
			const dir = repoWithDeps();
			const made = isolatedDir(createIsolated(dir, { pid: 4253 }));
			fs.rmSync(made, { recursive: true, force: true });
			expect(gitIn(dir, "worktree", "list")).toContain("isolated-4253");

			sweepIsolated(dir, { err: sink() });

			expect(gitIn(dir, "worktree", "list")).not.toContain("isolated-4253");
		});
	});

	describe("the flag itself", () => {
		it("never reaches vitest", async () => {
			const dir = repoWithDeps();
			let args: string[] = [];
			await main([isolatedFlag], {
				root: dir,
				pid: 4252,
				ledger: buildLedgerOf([]),
				out: sink(),
				err: sink(),
				fs: fakeFs(),
				spawnFn: (_bin: string, a: string[]) => {
					args = a;
					return fakeChild({ code: 0 });
				},
			});
			expect(args).not.toContain(isolatedFlag);
		});
	});

	describe("`--full`, the expand half of mantahostels#2278's default flip (mantahostels#3206)", () => {
		const fullWithCause = `${FULL_FLAG}=coverage`;
		it("never reaches vitest", async () => {
			const dir = repoWithDeps();
			let args: string[] = [];
			await main([fullWithCause], {
				root: dir,
				pid: 4266,
				ledger: buildLedgerOf([]),
				out: sink(),
				err: sink(),
				fs: fakeFs(),
				spawnFn: (_bin: string, a: string[]) => {
					args = a;
					return fakeChild({ code: 0 });
				},
			});
			expect(args).not.toContain(FULL_FLAG);
			expect(args).not.toContain(fullWithCause);
		});

		it('writes the certificate\'s scope carrying full: "flag" (mantahostels#3207)', async () => {
			const dir = repoWithDeps();
			let env: Record<string, string> = {};
			await main([fullWithCause], {
				root: dir,
				pid: 4268,
				ledger: buildLedgerOf([]),
				out: sink(),
				err: sink(),
				fs: fakeFs(),
				spawnFn: (
					_bin: string,
					_a: string[],
					opts: { env: Record<string, string> },
				) => {
					env = opts.env;
					return fakeChild({ code: 0 });
				},
			});
			expect(readLaunch(env).full).toBe("flag");
			expect(readLaunch(env).fullCause).toBe("coverage");
		});

		it("isolates on --full=<cause>", async () => {
			const dir = repoWithDeps();
			let cwd = "";
			await main([fullWithCause], {
				root: dir,
				pid: 4267,
				ledger: buildLedgerOf([]),
				out: sink(),
				err: sink(),
				fs: fakeFs(),
				spawnFn: (_bin: string, _a: string[], opts: { cwd: string }) => {
					cwd = opts.cwd;
					return fakeChild({ code: 0 });
				},
			});
			expect(cwd).toBe(worktreeOf(dir, 4267));
		});

		it("composes with --queue", async () => {
			const dir = repoWithDeps();
			let args: string[] = [];
			await main(["--queue", fullWithCause], {
				root: dir,
				pid: 4256,
				ledger: buildLedgerOf([]),
				gate: () => null,
				queueDir: qdir(),
				out: sink(),
				err: sink(),
				fs: fakeFs(),
				spawnFn: (_bin: string, a: string[]) => {
					args = a;
					return fakeChild({ code: 0 });
				},
			});
			expect(args).not.toContain(FULL_FLAG);
			expect(args).not.toContain(fullWithCause);
			expect(args).not.toContain("--queue");
		});

		it("composes with --isolated", async () => {
			const dir = repoWithDeps();
			let cwd = "";
			await main([isolatedFlag, fullWithCause], {
				root: dir,
				pid: 4257,
				ledger: buildLedgerOf([]),
				out: sink(),
				err: sink(),
				fs: fakeFs(),
				spawnFn: (_bin: string, _a: string[], opts: { cwd: string }) => {
					cwd = opts.cwd;
					return fakeChild({ code: 0 });
				},
			});
			expect(cwd).toBe(worktreeOf(dir, 4257));
		});

		it("composes with --shared, which escapes isolation exactly as it does without --full", async () => {
			const dir = repoWithDeps();
			let cwd = "";
			await main([SHARED_FLAG, fullWithCause], {
				root: dir,
				out: sink(),
				err: sink(),
				fs: fakeFs(),
				spawnFn: (_bin: string, _a: string[], opts: { cwd: string }) => {
					cwd = opts.cwd;
					return fakeChild({ code: 0 });
				},
			});
			expect(cwd).toBe(dir);
		});

		it("REFUSES a bare --full, naming no reason, and never spawns vitest (#182)", async () => {
			const dir = repoWithDeps();
			let spawned = false;
			const code = await main([FULL_FLAG], {
				root: dir,
				out: sink(),
				err: sink(),
				fs: fakeFs(),
				spawnFn: () => {
					spawned = true;
					return fakeChild({ code: 0 });
				},
			});
			expect(code).toBe(1);
			expect(spawned).toBe(false);
		});

		it("REFUSES --full=<cause> outside the six values, naming the bad word, and never spawns vitest (#182)", async () => {
			const dir = repoWithDeps();
			let spawned = false;
			const errChunks: string[] = [];
			const code = await main([`${FULL_FLAG}=bogus`], {
				root: dir,
				out: sink(),
				err: { write: (s: string) => errChunks.push(s) },
				fs: fakeFs(),
				spawnFn: () => {
					spawned = true;
					return fakeChild({ code: 0 });
				},
			});
			expect(code).toBe(1);
			expect(spawned).toBe(false);
			expect(errChunks.join("")).toContain("bogus");
		});

		it("names the six causes in the refusal", async () => {
			const dir = repoWithDeps();
			const errChunks: string[] = [];
			await main([FULL_FLAG], {
				root: dir,
				out: sink(),
				err: { write: (s: string) => errChunks.push(s) },
				fs: fakeFs(),
				spawnFn: () => fakeChild({ code: 0 }),
			});
			const text = errChunks.join("");
			for (const cause of FULL_CAUSES) expect(text).toContain(cause);
		});

		it("carries the diff the selection was computed from to the child, and nothing on a full run (#189)", async () => {
			const envOf = async (argv: string[], expand?: Expand) => {
				let env: Record<string, string> = {};
				await main(argv, {
					root: repoWithDeps(),
					out: sink(),
					err: sink(),
					fs: fakeFs(),
					...(expand ? { expand } : {}),
					spawnFn: (
						_bin: string,
						_a: string[],
						opts: { env: Record<string, string> },
					) => {
						env = opts.env;
						return fakeChild({ code: 0 });
					},
				});
				return env;
			};
			const fullEnv = await envOf([`${FULL_FLAG}=coverage`]);
			expect(readLaunch(fullEnv).changedPaths).toBeNull();
			expect(readLaunch(fullEnv).base).toBeNull();
			const narrowed = await envOf(["--changed", "HEAD"], () => ({
				argv: ["--passWithNoTests", "a.test.ts"],
				files: ["a.test.ts"],
				own: ["a.test.ts"],
				added: [],
				admissible: true,
				narrowed: false,
				changed: ["scripts/a.js", "docs/x.md"],
				base: "b".repeat(40),
				banner: "",
			}));
			expect(readLaunch(narrowed).changedPaths).toEqual([
				"scripts/a.js",
				"docs/x.md",
			]);
			expect(readLaunch(narrowed).base).toBe("b".repeat(40));
		});

		it("accepts each of the six causes and carries it to the child's env (#182)", async () => {
			for (const cause of FULL_CAUSES) {
				const dir = repoWithDeps();
				let env: Record<string, string> = {};
				await main([`${FULL_FLAG}=${cause}`], {
					root: dir,
					out: sink(),
					err: sink(),
					fs: fakeFs(),
					spawnFn: (
						_bin: string,
						_a: string[],
						opts: { env: Record<string, string> },
					) => {
						env = opts.env;
						return fakeChild({ code: 0 });
					},
				});
				expect(readLaunch(env).fullCause).toBe(cause);
			}
		});

		it("leaves a countable record of a refused launch, naming the refused word and why, rooted at the run's own tree (#182)", async () => {
			const dir = repoWithDeps();
			await main([`${FULL_FLAG}=bogus`], {
				root: dir,
				out: sink(),
				err: sink(),
				fs: fakeFs(),
				spawnFn: () => fakeChild({ code: 0 }),
			});
			const markers = readMarkers({ root: dir, store: FAIL_STORE });
			const refusal = markers.find((m: { refused?: boolean }) => m.refused);
			expect(refusal).toMatchObject({
				refused: true,
				refusedWhy: "full-cause",
				refusedWord: `${FULL_FLAG}=bogus`,
			});
		});
	});

	describe("the frozen worktree and the --shared escape, through `main` (mantahostels#2278)", () => {
		it("--shared escapes the frozen worktree back to the shared tree", async () => {
			const dir = repoWithDeps();
			let cwd = "";
			await main([`${FULL_FLAG}=coverage`, SHARED_FLAG], {
				root: dir,
				out: sink(),
				err: sink(),
				fs: fakeFs(),
				spawnFn: (_bin: string, _a: string[], opts: { cwd: string }) => {
					cwd = opts.cwd;
					return fakeChild({ code: 0 });
				},
			});
			expect(cwd).toBe(dir);
		});

		it("--shared wins even against an explicit --isolated, where the run executes", async () => {
			const dir = repoWithDeps();
			let cwd = "";
			await main([`${FULL_FLAG}=coverage`, isolatedFlag, SHARED_FLAG], {
				root: dir,
				out: sink(),
				err: sink(),
				fs: fakeFs(),
				spawnFn: (_bin: string, _a: string[], opts: { cwd: string }) => {
					cwd = opts.cwd;
					return fakeChild({ code: 0 });
				},
			});
			expect(cwd).toBe(dir);
		});

		it("--isolated runs a narrowed run in the frozen worktree", async () => {
			const dir = repoWithDeps();
			let cwd = "";
			await main([isolatedFlag, "-t", "corpus"], {
				root: dir,
				pid: 4272,
				ledger: buildLedgerOf([]),
				out: sink(),
				err: sink(),
				fs: fakeFs(),
				spawnFn: (_bin: string, _a: string[], opts: { cwd: string }) => {
					cwd = opts.cwd;
					return fakeChild({ code: 0 });
				},
			});
			expect(cwd).toBe(worktreeOf(dir, 4272));
		});
	});

	describe("the default's base and the run's selection (mantahostels#3208)", () => {
		describe("`readDefaultChangedBase`", () => {
			it("falls back to HEAD where origin/main does not exist", () => {
				expect(
					readDefaultChangedBase(repo(), fakeExec({ hasOrigin: false })),
				).toBe("HEAD");
			});

			it("resolves the merge-base where origin/main exists", () => {
				expect(
					readDefaultChangedBase(
						repo(),
						fakeExec({ hasOrigin: true, mergeBase: "abc123" }),
					),
				).toBe("abc123");
			});

			it("takes the merge-base with origin/main, never origin/landing (#4458)", () => {
				const read: string[][] = [];
				const execFn = (_file: string, args: string[]) => {
					read.push(args);
					return args[0] === "merge-base" ? "main-base\n" : "tip\n";
				};
				expect(readDefaultChangedBase(repo(), execFn)).toBe("main-base");
				expect(read).toEqual([
					["rev-parse", "--verify", "--quiet", "origin/main"],
					["merge-base", "HEAD", "origin/main"],
				]);
			});

			it("falls back to HEAD where the merge-base itself cannot be resolved", () => {
				const execFn = (
					file: string,
					args: string[],
					opts: ExecFileSyncOptions,
				) => {
					if (args[0] === "rev-parse" && args.includes("origin/main"))
						return "origin-sha\n";
					if (args[0] === "merge-base") throw new Error("no common ancestor");
					return cp.execFileSync(file, args, opts);
				};
				expect(readDefaultChangedBase(repo(), execFn)).toBe("HEAD");
			});
		});

		describe("a failed narrowing is refused, never widened (#2698)", () => {
			const listThrowing = (error: Error) =>
				execAnswering({
					"origin/main": () => {
						throw new Error("unknown revision or path");
					},
					diff: () => "a.test.ts\n",
					list: () => {
						throw error;
					},
				});
			const timeout = Object.assign(new Error("spawnSync vitest ETIMEDOUT"), {
				code: "ETIMEDOUT",
			});
			const failures = [
				[
					"a failing diff",
					() => fakeExec({ failDiff: true }),
					"git diff failed",
				],
				[
					"a failing `vitest list`",
					() => fakeExec({ diff: ["a.test.ts"], failList: true }),
					"vitest list failed",
				],
				[
					"a `vitest list` timeout",
					() => listThrowing(timeout),
					"vitest list timed out after 120 s",
				],
				[
					"a thrown exception",
					() =>
						listThrowing(new TypeError("cannot read properties of undefined")),
					"cannot read properties of undefined",
				],
			] as const;
			const routes = [
				["shared", [SHARED_FLAG, "--changed"]],
				["isolated", [isolatedFlag, "--changed", "HEAD"]],
				["the queue", ["--queue", SHARED_FLAG, "--changed"]],
			] as const;

			const cases = [
				...failures.map((f) => [routes[0], f] as const),
				...routes.slice(1).map((r) => [r, failures[0]] as const),
			];
			for (const [[route, argv], [failure, exec, cause]] of cases)
				it(`refuses ${failure} on the ${route} route: its cause and the --full= line, nothing spawned, exit 1`, async () => {
					const dir = repoWithDeps();
					const queueDir = qdir();
					const out = sink();
					const err = sink();
					let spawned = 0;
					const code = await main([...argv], {
						root: dir,
						pid: 6101,
						ledger: buildLedgerOf([]),
						execFn: exec(),
						loadEdges: () => ({}),
						renderEdges: () => ({}),
						out,
						err,
						fs: fakeFs(),
						queueDir,
						queueLog: path.join(queueDir, "exits.jsonl"),
						spawnFn: () => {
							spawned += 1;
							return fakeChild({ code: 0 });
						},
					});
					expect(code).toBe(1);
					expect(spawned).toBe(0);
					const said = err.text.join("");
					expect(said).toContain("NARROWING FAILED, SO NOTHING RAN");
					expect(said).toContain(cause);
					expect(said).toMatch(/node \S*run-vitest\.js --full=<cause>/);
					expect(out.text.join("")).not.toContain("ESCALATED");
					expect(
						fs
							.readdirSync(queueDir)
							.filter((f) => f.startsWith("wfc-suite-queue-")),
					).toEqual([]);
				});

			it("refuses on the queue's re-check, ending the wait and leaving the queue", async () => {
				const queueDir = qdir();
				let tip = 0;
				let lists = 0;
				const execFn = execAnswering({
					"origin/main": () => {
						throw new Error("unknown revision or path");
					},
					"rev-parse": () => `tip-${tip++}\n`,
					diff: () => "docs/x.md\n",
					list: () => {
						lists += 1;
						if (lists > 1) throw new Error("vitest list failed");
						return "a.test.ts\n";
					},
				});
				const err = sink();
				let spawned = 0;
				const code = await main(["--queue", SHARED_FLAG, "--changed"], {
					root: repo(),
					execFn,
					loadEdges: () => ({}),
					renderEdges: () => ({}),
					out: sink(),
					err,
					fs: fakeFs(),
					queueDir,
					queueLog: path.join(queueDir, "exits.jsonl"),
					gate: () => ({ limb: "count" }),
					sleepFn: () => Promise.resolve(),
					spawnFn: () => {
						spawned += 1;
						return fakeChild({ code: 0 });
					},
				});
				expect(code).toBe(1);
				expect(spawned).toBe(0);
				expect(lists).toBeGreaterThan(1);
				expect(err.text.join("")).toContain("vitest list failed");
				expect(err.text.join("")).toContain("--full=<cause>");
				expect(
					fs
						.readdirSync(queueDir)
						.filter((f) => f.startsWith("wfc-suite-queue-")),
				).toEqual([]);
			});

			it("refuses an explicit --changed <ref> whose expansion fails, the same way", async () => {
				const err = sink();
				let spawned = 0;
				const code = await main(["--changed", "HEAD", SHARED_FLAG], {
					root: repo(),
					execFn: fakeExec({ failDiff: true }),
					loadEdges: () => ({}),
					renderEdges: () => ({}),
					out: sink(),
					err,
					spawnFn: () => {
						spawned += 1;
						return fakeChild({ code: 0 });
					},
				});
				expect(code).toBe(1);
				expect(spawned).toBe(0);
				expect(err.text.join("")).toContain(
					"--changed could not be expanded: git diff failed",
				);
				expect(err.text.join("")).toContain("--full=<cause>");
			});
		});

		describe("with a session id, in a worktree built from a launch snapshot of the session's tree (#5717)", () => {
			const headText = "committed\n";
			const sharedLinks = new Set(["node_modules"]);

			function dirtyCheckout({ linked = false } = {}) {
				const checkout = repoWithDeps();
				const files = ["mine.txt", "gone.txt", "held.txt", "orphan.txt"];
				for (const f of files)
					fs.writeFileSync(path.join(checkout, f), headText);
				gitIn(checkout, "add", ...files);
				gitIn(checkout, "commit", "-q", "-m", "four files");
				fs.appendFileSync(
					path.join(checkout, ".git", "info", "exclude"),
					"node_modules\n",
				);
				const dir = linked ? linkedWorktreeOf(checkout) : checkout;
				fs.writeFileSync(path.join(dir, "mine.txt"), "mine\n");
				fs.rmSync(path.join(dir, "gone.txt"));
				fs.writeFileSync(path.join(dir, "brand-new.test.ts"), "//\n");
				fs.writeFileSync(path.join(dir, "held.txt"), "neighbour\n");
				fs.writeFileSync(path.join(dir, "orphan.txt"), "orphan\n");
				return dir;
			}

			function linkedWorktreeOf(checkout: string) {
				const wt = path.join(path.dirname(checkout), "session-wt");
				gitIn(checkout, "worktree", "add", "-q", "--detach", wt);
				fs.symlinkSync(
					path.join(checkout, "node_modules"),
					path.join(wt, "node_modules"),
				);
				return wt;
			}

			const ledger = (dir: string) =>
				buildLedgerOf(
					["mine.txt", "gone.txt", "brand-new.test.ts", "held.txt"],
					[buildLiveLock("held.txt", { sessionId: "neighbour", tree: dir })],
				);

			const execFn = (
				file: string,
				args: string[],
				opts: ExecFileSyncOptions,
			) => {
				if (args[0] === "rev-parse" && args.includes("origin/main"))
					throw new Error("unknown revision or path");
				if (args[0] === "list") return "brand-new.test.ts\n";
				return cp.execFileSync(file, args, opts);
			};

			async function runSeeing(
				dir: string,
				argv: string[],
				extra: Record<string, unknown>,
			) {
				const seen = {
					cwd: "",
					env: {} as Record<string, string>,
					status: [] as string[],
					read: (() => null) as (f: string) => string | null,
					tree: null as string | null,
				};
				const out = sink();
				const err = sink();
				const code = await main(argv, {
					root: dir,
					ledger: ledger(dir),
					execFn,
					loadEdges: () => ({}),
					renderEdges: () => ({}),
					out,
					err,
					fs: fakeFs(),
					spawnFn: (
						_bin: string,
						_a: string[],
						opts: { cwd: string; env: Record<string, string> },
					) => {
						seen.cwd = opts.cwd;
						seen.env = opts.env;
						seen.status = gitIn(opts.cwd, "status", "--porcelain", "-uall")
							.split("\n")
							.filter(Boolean)
							.map((line) => line.slice(3))
							.filter((p) => !sharedLinks.has(p))
							.sort();
						const contents = new Map(
							["mine.txt", "gone.txt", "held.txt", "orphan.txt"].map((f) => {
								const p = path.join(opts.cwd, f);
								return [
									f,
									fs.existsSync(p) ? fs.readFileSync(p, "utf8") : null,
								];
							}),
						);
						seen.read = (f) => contents.get(f) ?? null;
						seen.tree = endOfRunTreeIdentity(opts.cwd);
						return fakeChild({ code: 0 });
					},
					...extra,
				});
				return { code, seen, out: out.text.join(""), err: err.text.join("") };
			}

			it("carries every uncommitted file but one a live neighbour holds, which it reads at HEAD's version, naming it", async () => {
				const dir = dirtyCheckout();
				const { code, seen, out, err } = await runSeeing(dir, [], {
					pid: 5401,
					sessionId: "mine",
				});
				expect(code).toBe(0);
				expect(seen.cwd).toBe(worktreeOf(dir, 5401));
				expect(seen.status).toEqual([
					"brand-new.test.ts",
					"gone.txt",
					"mine.txt",
					"orphan.txt",
				]);
				expect(seen.read("mine.txt")).toBe("mine\n");
				expect(seen.read("gone.txt")).toBe(null);
				expect(seen.read("held.txt")).toBe(headText);
				expect(seen.read("orphan.txt")).toBe("orphan\n");
				expect(out).toContain(
					"reading a launch snapshot of this tree that carries 4 uncommitted file(s)",
				);
				expect(err).toContain(
					"1 uncommitted file(s) another live session holds are read at HEAD's version, not theirs: held.txt\n",
				);
				expect(fs.readFileSync(path.join(dir, "held.txt"), "utf8")).toBe(
					"neighbour\n",
				);
			});

			it("carries staged, unstaged and untracked content, and leaves an ignored file out", async () => {
				const dir = dirtyCheckout({ linked: true });
				fs.writeFileSync(path.join(dir, "mine.txt"), "staged\n");
				gitIn(dir, "add", "mine.txt");
				fs.writeFileSync(path.join(dir, "orphan.txt"), "unstaged\n");
				fs.writeFileSync(path.join(dir, "loose.txt"), "untracked\n");
				fs.appendFileSync(
					path.join(
						gitTrimmedIn(dir, "rev-parse", "--git-common-dir"),
						"info",
						"exclude",
					),
					"ignored.txt\n",
				);
				fs.writeFileSync(path.join(dir, "ignored.txt"), "ignored\n");
				const seen: Record<string, string | null> = {};
				const { code } = await runSeeing(dir, [], {
					pid: 5421,
					sessionId: "mine",
					spawnFn: (_bin: string, _a: string[], opts: { cwd: string }) => {
						for (const f of [
							"mine.txt",
							"orphan.txt",
							"loose.txt",
							"ignored.txt",
						]) {
							const p = path.join(opts.cwd, f);
							seen[f] = fs.existsSync(p) ? fs.readFileSync(p, "utf8") : null;
						}
						return fakeChild({ code: 0 });
					},
				});
				expect(code).toBe(0);
				expect(seen).toEqual({
					"mine.txt": "staged\n",
					"orphan.txt": "unstaged\n",
					"loose.txt": "untracked\n",
					"ignored.txt": null,
				});
			});

			it("reads its snapshot through a write to the live tree mid-run, so the tree it attests is the one it launched on", async () => {
				const dir = dirtyCheckout({ linked: true });
				const seen = { before: "", after: "", content: "", isolated: false };
				const { code } = await runSeeing(dir, [], {
					pid: 5422,
					sessionId: "mine",
					spawnFn: (
						_bin: string,
						_a: string[],
						opts: { cwd: string; env: Record<string, string> },
					) => {
						seen.isolated = readLaunch(opts.env).isolated;
						seen.before = endOfRunTreeIdentity(opts.cwd) ?? "";
						fs.writeFileSync(path.join(dir, "mine.txt"), "written mid-run\n");
						fs.writeFileSync(path.join(dir, "later.test.ts"), "//\n");
						seen.after = endOfRunTreeIdentity(opts.cwd) ?? "";
						seen.content = fs.readFileSync(
							path.join(opts.cwd, "mine.txt"),
							"utf8",
						);
						return fakeChild({ code: 0 });
					},
				});
				expect(code).toBe(0);
				expect(seen.before).not.toBe("");
				expect(seen.after).toBe(seen.before);
				expect(seen.content).toBe("mine\n");
				expect(seen.isolated).toBe(true);
			});

			it("hands vitest an absolute named path inside the tree as its path inside the snapshot", async () => {
				const dir = dirtyCheckout({ linked: true });
				const argv: string[][] = [];
				const outside = path.join(path.dirname(dir), "elsewhere.test.ts");
				await runSeeing(dir, [path.join(dir, "brand-new.test.ts"), outside], {
					pid: 5423,
					sessionId: "mine",
					spawnFn: (_bin: string, a: string[]) => {
						argv.push(a);
						return fakeChild({ code: 0 });
					},
				});
				expect(argv).toHaveLength(1);
				expect(argv[0]).toContain("brand-new.test.ts");
				expect(argv[0]).toContain(outside);
				expect(argv[0]).not.toContain(path.join(dir, "brand-new.test.ts"));
			});

			it("carries every dirty file of a linked worktree, Bash-route writes the ledger never saw included (#3786)", async () => {
				const wt = dirtyCheckout({ linked: true });
				const { code, seen, err } = await runSeeing(wt, [], {
					pid: 5402,
					sessionId: "mine",
				});
				expect(code).toBe(0);
				expect(seen.cwd).toBe(worktreeOf(wt, 5402));
				expect(seen.status).toEqual([
					"brand-new.test.ts",
					"gone.txt",
					"held.txt",
					"mine.txt",
					"orphan.txt",
				]);
				expect(seen.read("orphan.txt")).toBe("orphan\n");
				expect(seen.read("held.txt")).toBe("neighbour\n");
				expect(err).not.toContain("not attributable");
			});

			it("refuses a full run over a linked worktree's Bash-route writes, naming them (#3786)", async () => {
				const { code, seen, err } = await runSeeing(
					dirtyCheckout({ linked: true }),
					["--full=coverage"],
					{ pid: 5404, sessionId: "mine" },
				);
				expect(code).toBe(1);
				expect(seen.cwd).toBe("");
				expect(err).toContain("--isolated REFUSED: 5 file(s)");
				expect(err).toContain("  orphan.txt\n");
			});

			it("refuses a failed narrowing on the snapshot route, spawning nothing and leaving no worktree (#2698)", async () => {
				const dir = dirtyCheckout();
				const { code, seen, err } = await runSeeing(dir, ["--changed"], {
					pid: 5402,
					sessionId: "mine",
					execFn: (file: string, args: string[], opts: ExecFileSyncOptions) => {
						if (args[0] === "list") throw new Error("vitest list failed");
						return execFn(file, args, opts);
					},
				});
				expect(code).toBe(1);
				expect(seen.cwd).toBe("");
				expect(err).toContain("NARROWING FAILED, SO NOTHING RAN");
				expect(err).toContain("vitest list failed");
				expect(err).toContain("--full=<cause>");
				expect(fs.existsSync(worktreeOf(dir, 5402))).toBe(false);
			});

			it("names the session's new test file in the run-cost report", async () => {
				vi.stubEnv("CI", "");
				const dir = dirtyCheckout();
				const out = sink();
				const code = await main([], {
					root: dir,
					pid: 5410,
					sessionId: "mine",
					ledger: ledger(dir),
					execFn,
					loadEdges: () => ({}),
					renderEdges: () => ({}),
					out,
					err: sink(),
					fs: fakeFs(),
					spawnFn: (
						_bin: string,
						_a: string[],
						opts: { cwd: string; env: Record<string, string> },
					) => {
						fs.writeFileSync(
							opts.env[TIMINGS_ENV],
							JSON.stringify({
								seconds: { [path.join(opts.cwd, "brand-new.test.ts")]: 12 },
								notRun: {},
							}),
						);
						return fakeChild({ code: 0 });
					},
				});
				expect(code).toBe(0);
				expect(out.text.join("")).toMatch(
					/RUN COST: brand-new\.test\.ts took 12\.0 s.*new since/,
				);
			});

			it("carries a file the session renamed with git mv and then edited, or deleted with rm, and reads a deletion a neighbour holds at HEAD (#1791)", async () => {
				const dir = dirtyCheckout();
				const added = ["old.test.ts", "rm-gone.txt", "theirs-gone.txt"];
				for (const f of added) fs.writeFileSync(path.join(dir, f), headText);
				gitIn(dir, "add", ...added);
				gitIn(dir, "commit", "-q", "-m", "three more");
				gitIn(dir, "mv", "old.test.ts", "new.test.ts");
				fs.writeFileSync(path.join(dir, "new.test.ts"), "edited\n");
				fs.rmSync(path.join(dir, "rm-gone.txt"));
				fs.rmSync(path.join(dir, "theirs-gone.txt"));
				const existed: Record<string, boolean> = {};
				const code = await main([], {
					root: dir,
					pid: 5409,
					sessionId: "mine",
					ledger: buildLedgerOf(
						["new.test.ts"],
						[
							buildLiveLock("theirs-gone.txt", {
								sessionId: "neighbour",
								tree: dir,
							}),
						],
					),
					execFn,
					loadEdges: () => ({}),
					renderEdges: () => ({}),
					out: sink(),
					err: sink(),
					fs: fakeFs(),
					spawnFn: (_bin: string, _a: string[], opts: { cwd: string }) => {
						for (const f of ["new.test.ts", ...added])
							existed[f] = fs.existsSync(path.join(opts.cwd, f));
						return fakeChild({ code: 0 });
					},
				});
				expect(code).toBe(0);
				expect(existed).toEqual({
					"old.test.ts": false,
					"new.test.ts": true,
					"rm-gone.txt": false,
					"theirs-gone.txt": true,
				});
			});

			it("records its launch snapshot, a new file included and a neighbour's held file left at HEAD, as the tree it read", async () => {
				const dir = dirtyCheckout();
				const { seen } = await runSeeing(dir, [], {
					pid: 5402,
					sessionId: "mine",
				});
				expect(seen.tree).not.toBe(null);
				const differs = gitIn(
					dir,
					"diff-tree",
					"-r",
					"--name-only",
					"HEAD^{tree}",
					present(seen.tree),
				)
					.split("\n")
					.filter(Boolean);
				expect(differs).toEqual([
					"brand-new.test.ts",
					"gone.txt",
					"mine.txt",
					"orphan.txt",
				]);
				expect(gitIn(dir, "cat-file", "-p", `${seen.tree}:mine.txt`)).toBe(
					"mine\n",
				);
			});

			it("still refuses a full isolated run over the session's own uncommitted files, naming the one it modified", async () => {
				const dir = dirtyCheckout();
				const { code, seen, err } = await runSeeing(
					dir,
					[`${FULL_FLAG}=coverage`],
					{ pid: 5406, sessionId: "mine" },
				);
				expect(code).toBe(1);
				expect(seen.cwd).toBe("");
				expect(err).toContain("REFUSED");
				expect(err).toContain("mine.txt");
			});

			it("tears its worktree down on green and red, and sweeps a dead run's leftover", async () => {
				for (const code of [0, 1]) {
					const dir = dirtyCheckout();
					const leftover = createIsolated(dir, { pid: 5407 });
					expect(leftover.error).toBe(null);
					const exit = await main([], {
						root: dir,
						pid: 5408,
						sessionId: "mine",
						ledger: ledger(dir),
						alive: () => false,
						execFn,
						loadEdges: () => ({}),
						renderEdges: () => ({}),
						out: sink(),
						err: sink(),
						fs: fakeFs(),
						spawnFn: () => fakeChild({ code }),
					});
					expect(exit).toBe(code);
					expect(fs.existsSync(worktreeOf(dir, 5407))).toBe(false);
					expect(fs.existsSync(worktreeOf(dir, 5408))).toBe(false);
					const listed = gitIn(dir, "worktree", "list");
					expect(listed).not.toContain(worktreeOf(dir, 5407));
					expect(listed).not.toContain(worktreeOf(dir, 5408));
				}
			});

			it("tears its worktree down when the wrapper is SIGTERMed mid-run", async () => {
				const wt = dirtyCheckout({ linked: true });
				const ready = path.join(path.dirname(wt), "spawned");
				const wrapper = keptSpawn("signal").spawn(
					process.execPath,
					[
						"-e",
						`require(${JSON.stringify(path.resolve("scripts/run-vitest.js"))}).main(
							["brand-new.test.ts"],
							{
								root: ${JSON.stringify(wt)},
								pid: 5424,
								sessionId: "mine",
								ledger: { readWritesBy: () => [], readLocks: () => [], subjectPath: (p) => p },
								loadEdges: () => ({}),
								renderEdges: () => ({}),
								stall: 0,
								out: { write: () => true },
								err: { write: () => true },
								spawnFn: (_bin, _a, opts) => {
									require("node:fs").writeFileSync(${JSON.stringify(ready)}, "");
									return require("node:child_process").spawn("sleep", ["30"], { ...opts, stdio: ["ignore", "pipe", "pipe"] });
								},
							},
						);`,
					],
					{ stdio: "ignore" },
				);
				const by = Date.now() + 10_000;
				while (!fs.existsSync(ready) && Date.now() < by)
					await new Promise((r) => setTimeout(r, 50));
				expect(fs.existsSync(worktreeOf(wt, 5424))).toBe(true);
				await new Promise<void>((resolve) => {
					wrapper.on("close", () => resolve());
					wrapper.kill("SIGTERM");
				});
				expect(fs.existsSync(worktreeOf(wt, 5424))).toBe(false);
			});

			it("falls back to the shared tree, saying so, where the worktree cannot be built", async () => {
				const dir = dirtyCheckout();
				const { seen, err } = await runSeeing(dir, [], {
					pid: 5409,
					sessionId: "mine",
					worktreeFs: {
						...fs,
						symlinkSync: () => {
							throw new Error("EPERM");
						},
					},
				});
				expect(seen.cwd).toBe(dir);
				expect(err).toContain("reading the working tree instead");
				expect(fs.existsSync(worktreeOf(dir, 5409))).toBe(false);
			});

			it("falls back to the shared tree, saying so, where the snapshot cannot be written", async () => {
				const dir = dirtyCheckout({ linked: true });
				const blob = gitTrimmedIn(dir, "rev-parse", "HEAD:mine.txt");
				cp.execFileSync("git", ["update-index", "--index-info"], {
					cwd: dir,
					input: `0 ${"0".repeat(40)}\tmine.txt\n100644 ${blob} 1\tmine.txt\n100644 ${blob} 2\tmine.txt\n`,
				});
				const { seen, err } = await runSeeing(dir, [], {
					pid: 5410,
					sessionId: "mine",
				});
				expect(seen.cwd).toBe(dir);
				expect(err).toContain(
					"touched tests: could not write the launch snapshot",
				);
				expect(err).toContain("reading the working tree instead");
				expect(fs.existsSync(worktreeOf(dir, 5410))).toBe(false);
			});

			it("links no shared artefact the checkout lacks, so a walk over its tree does not throw (#822)", async () => {
				const dir = dirtyCheckout();
				fs.rmSync(path.join(dir, "node_modules"), { recursive: true });
				const config = ".claude/workflow-core.json";
				fs.mkdirSync(path.join(dir, ".claude"), { recursive: true });
				fs.writeFileSync(
					path.join(dir, config),
					JSON.stringify({ worktreeLinks: [".env"] }),
				);
				gitIn(dir, "add", "-f", config);
				gitIn(dir, "commit", "-qm", "links", "--", config);
				fs.writeFileSync(path.join(dir, ".env"), "canonical\n");
				fs.appendFileSync(path.join(dir, ".git", "info", "exclude"), ".env\n");
				const seen = { deps: true, declared: false, walk: "" };
				const { code } = await runSeeing(dir, [], {
					pid: 5412,
					sessionId: "mine",
					spawnFn: (_bin: string, _a: string[], opts: { cwd: string }) => {
						seen.deps =
							fs.lstatSync(path.join(opts.cwd, "node_modules"), {
								throwIfNoEntry: false,
							}) !== undefined;
						seen.declared =
							fs
								.lstatSync(path.join(opts.cwd, ".env"), {
									throwIfNoEntry: false,
								})
								?.isSymbolicLink() === true;
						try {
							for (const entry of fs.readdirSync(opts.cwd, {
								recursive: true,
							}))
								fs.statSync(path.join(opts.cwd, String(entry)));
						} catch (error) {
							seen.walk = String(error);
						}
						return fakeChild({ code: 0 });
					},
				});
				expect(code).toBe(0);
				expect(seen.deps).toBe(false);
				expect(seen.declared).toBe(true);
				expect(seen.walk).toBe("");
			});

			describe("`npm run test:changed`, in the same snapshot (#1217)", () => {
				const buildReaders = () => ({
					"mine.txt": ["mine.test.ts"],
					"held.txt": ["held.test.ts"],
					"orphan.txt": ["orphan.test.ts"],
				});

				it("selects and reads every uncommitted file but a neighbour's held one, and stays admissible", async () => {
					const dir = dirtyCheckout();
					const { code, seen } = await runSeeing(dir, ["--changed"], {
						pid: 5413,
						sessionId: "mine",
						renderEdges: buildReaders,
					});
					expect(code).toBe(0);
					expect(seen.cwd).toBe(worktreeOf(dir, 5413));
					expect(seen.read("held.txt")).toBe(headText);
					expect(seen.read("orphan.txt")).toBe("orphan\n");
					expect(present(readLaunch(seen.env).changedPaths).sort()).toEqual([
						"brand-new.test.ts",
						"gone.txt",
						"mine.txt",
						"orphan.txt",
					]);
					expect(readLaunch(seen.env).admissible).toBe(true);
					expect(readLaunch(seen.env).viaChanged).toBe(true);
					expect(fs.existsSync(worktreeOf(dir, 5413))).toBe(false);
				});

				it("re-queues whole a queued run whose snapshot plan takes the whole slot (#2931)", async () => {
					const dir = wholeRepo(dirtyCheckout());
					const joined = vi.fn();
					const gateRead = vi
						.fn<(command: string, weight: unknown) => null>()
						.mockReturnValue(null);
					const { code, seen, err } = await runSeeing(
						dir,
						["--queue", "--changed"],
						{
							pid: 5420,
							sessionId: "mine",
							renderEdges: () =>
								joined.mock.calls.length === 0
									? buildReaders()
									: { ...buildReaders(), "mine.txt": WHOLE_SLOT_TESTS },
							queueDir: qdir(),
							queueFs: { ...fs, writeFileSync: joined },
							gateRead,
						},
					);
					expect(code).toBe(0);
					expect(joined).toHaveBeenCalledTimes(2);
					expect(gateRead.mock.calls.at(0)?.[1]).toMatchObject({
						wholeSlot: false,
					});
					expect(gateRead.mock.calls.at(-1)?.[1]).toMatchObject({
						wholeSlot: true,
					});
					expect(err).toContain("joining the queue again, whole");
					expect(seen.cwd).toBe(worktreeOf(dir, 5420));
					expect(readLaunch(seen.env)).toMatchObject({ wholeSlot: true });
				});

				it("brings a stale manifest up to date before planning, so the run selects its readers and its certificate attests it (#1860)", async () => {
					const dir = dirtyCheckout();
					fs.mkdirSync(path.join(dir, "docs"));
					fs.writeFileSync(path.join(dir, EDGES_FILE), "stale\n");
					gitIn(dir, "add", EDGES_FILE);
					gitIn(dir, "commit", "-q", "-m", "stale manifest");
					const argv: string[][] = [];
					const claimed: string[] = [];
					let env: Record<string, string> = {};
					const { out } = await runSeeing(dir, ["--changed"], {
						pid: 5419,
						sessionId: "mine",
						renderEdges: () => ({
							...buildReaders(),
							[EDGES_FILE]: ["manifest.test.ts"],
						}),
						claimFn: (file: string) => {
							claimed.push(file);
							return { outcome: "claimed" };
						},
						spawnFn: (
							_bin: string,
							a: string[],
							opts: { env: Record<string, string> },
						) => {
							argv.push(a);
							env = opts.env;
							return fakeChild({ code: 0 });
						},
					});
					expect(out).toContain("brought up to date");
					expect(claimed).toEqual([path.join(dir, EDGES_FILE)]);
					expect(fs.readFileSync(path.join(dir, EDGES_FILE), "utf8")).toContain(
						'"manifest.test.ts"',
					);
					expect(readLaunch(env).changedPaths).toContain(EDGES_FILE);
					expect(argv[0]).toContain("manifest.test.ts");
				});

				const extractorFile = "scripts/lib/test-read-edges.js";

				async function queuedAcrossCommit(loaded: string) {
					const dir = dirtyCheckout();
					fs.mkdirSync(path.join(dir, "docs"));
					fs.mkdirSync(path.join(dir, "scripts", "lib"), { recursive: true });
					fs.writeFileSync(path.join(dir, EDGES_FILE), "stale\n");
					fs.writeFileSync(path.join(dir, extractorFile), "old walk\n");
					gitIn(dir, "add", EDGES_FILE, extractorFile);
					gitIn(dir, "commit", "-q", "-m", "stale manifest, old walk");
					const gateRead = vi.fn(() => {
						if (gateRead.mock.calls.length === 1) {
							fs.writeFileSync(path.join(dir, extractorFile), "new walk\n");
							gitIn(dir, "commit", "-q", "-am", "new walk");
						}
						return null;
					});
					let env: Record<string, string> = {};
					const got = await runSeeing(dir, ["--queue", "--changed"], {
						pid: 5579,
						sessionId: "mine",
						renderEdges: () => ({ [EDGES_FILE]: ["manifest.test.ts"] }),
						renderSnapshot: {
							root: dir,
							loaded: new Map([[extractorFile, loaded]]),
						},
						claimFn: () => ({ outcome: "claimed" }),
						queueDir: qdir(),
						gateRead,
						spawnFn: (
							_bin: string,
							_a: string[],
							opts: { env: Record<string, string> },
						) => {
							env = opts.env;
							return fakeChild({ code: 0 });
						},
					});
					expect(gateRead).toHaveBeenCalled();
					return {
						...got,
						admissible: readLaunch(env).admissible,
						manifest: fs.readFileSync(path.join(dir, EDGES_FILE), "utf8"),
					};
				}

				it("leaves the manifest alone, and marks the run not admissible saying why, where a queued run loaded the walk a commit during its wait replaced (#5579, #5635)", async () => {
					const got = await queuedAcrossCommit("old walk\n");
					expect(got.manifest).toBe("stale\n");
					expect(got.out).not.toContain("brought up to date");
					expect(got.err).toContain(
						`left alone: the render code this run loaded (${extractorFile})`,
					);
					expect(got.admissible).toBe(false);
					expect(got.out).toContain(
						`Readers selected while the render code this run loaded (${extractorFile}) differs from the tree it renders, so this run is not admissible`,
					);
				});

				it("brings it up to date, and keeps the run admissible, where a queued run loaded the walk its tree holds (#5579, #5635)", async () => {
					const got = await queuedAcrossCommit("new walk\n");
					expect(got.manifest).toContain('"manifest.test.ts"');
					expect(got.out).toContain("brought up to date");
					expect(got.out).not.toContain(
						"Readers selected with the render code",
					);
					expect(got.admissible).toBe(true);
				});

				it("hands vitest the snapshot's readers, and none of a neighbour's held file", async () => {
					const dir = dirtyCheckout();
					const argv: string[][] = [];
					await runSeeing(dir, ["--changed"], {
						pid: 5414,
						sessionId: "mine",
						renderEdges: buildReaders,
						spawnFn: (_bin: string, a: string[]) => {
							argv.push(a);
							return fakeChild({ code: 0 });
						},
					});
					expect(argv).toHaveLength(1);
					expect(argv[0]).toContain("mine.test.ts");
					expect(argv[0]).not.toContain("held.test.ts");
					expect(argv[0]).toContain("orphan.test.ts");
				});

				it("keeps a typed --isolated's refusal of a bare --changed", async () => {
					const dir = dirtyCheckout();
					const { code, seen, err } = await runSeeing(
						dir,
						["--changed", "--isolated"],
						{ pid: 5417, sessionId: "mine" },
					);
					expect(code).toBe(1);
					expect(seen.cwd).toBe("");
					expect(err).toContain("--isolated REFUSED: a bare `--changed`");
				});

				it("falls back to the shared tree, saying so, where the worktree cannot be built", async () => {
					const dir = dirtyCheckout();
					const { seen, err } = await runSeeing(dir, ["--changed"], {
						pid: 5416,
						sessionId: "mine",
						worktreeFs: {
							...fs,
							symlinkSync: () => {
								throw new Error("EPERM");
							},
						},
					});
					expect(seen.cwd).toBe(dir);
					expect(err).toContain("test:changed: ");
					expect(err).toContain("reading the working tree instead");
				});
			});

			describe("a file an inline python/node program quoted (#1220)", () => {
				const buildQuoting = (dir: string, at: number) => ({
					...ledger(dir),
					readSelectsBy: () => [{ path: "orphan.txt", at }],
				});

				it("never lets a quote make --isolated refuse", async () => {
					const dir = dirtyCheckout();
					const { err } = await runSeeing(dir, ["--isolated", "x.test.ts"], {
						pid: 5420,
						sessionId: "mine",
						ledger: buildQuoting(dir, Date.now() + 60_000),
					});
					expect(err).toContain("REFUSED");
					expect(err).not.toContain("orphan.txt");
				});
			});
		});
	});

	describe("own work only: a run leaves a neighbour's commits to its own certificate (#1216)", () => {
		function ownRange(dir: string) {
			const commit = (f: string, text: string) => {
				fs.writeFileSync(path.join(dir, f), text);
				gitIn(dir, "add", f);
				gitIn(dir, "commit", "-qm", f);
				return gitTrimmedIn(dir, "rev-parse", "HEAD");
			};
			gitIn(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
			const base = gitTrimmedIn(dir, "rev-parse", "HEAD");
			const mine = commit("mine.js", "1\n");
			const theirs = commit("theirs.js", "1\n");
			const loose = commit("loose.js", "1\n");
			return { base, mine, theirs, loose };
		}

		const ranges: Record<string, ReturnType<typeof ownRange>> = {};
		const ownRangeTemplate = defineTemplate({
			plain: (at) => {
				repoTemplate.instantiate(at);
				ranges.plain = ownRange(at);
			},
			deps: (at) => {
				repoWithDepsTemplate.instantiate(at);
				ranges.deps = ownRange(path.join(at, "repo"));
			},
		});

		function withOwnRange(variant: "plain" | "deps") {
			const at =
				variant === "plain"
					? mkDirOutsideRepo("runvitest-")
					: mkScratchDir("runvitest-deps-");
			dirs.push(at);
			ownRangeTemplate.instantiate(at, variant);
			const dir = variant === "plain" ? at : path.join(at, "repo");
			return { dir, r: ranges[variant] };
		}

		const buildCommitLedgerOf = (ledgers: Record<string, string[] | null>) => ({
			ledgerRoot: () => "/main",
			readCommitsBy: (id: string) => (id in ledgers ? ledgers[id] : []),
			readOwnersOf: (commits: string[]) =>
				new Map(
					Object.entries(ledgers).flatMap(([id, shas]) =>
						(shas ?? []).filter((s) => commits.includes(s)).map((s) => [s, id]),
					),
				),
		});

		const cwdOf = (opts: object): string => {
			if (!("cwd" in opts) || typeof opts.cwd !== "string")
				throw new Error("execFn: a list call names no cwd");
			return opts.cwd;
		};

		const execFn = (file: string, args: string[], opts: object) => {
			if (args[0] !== "list") return cp.execFileSync(file, args, opts);
			const cwd = cwdOf(opts);
			const changed = args.indexOf("--changed");
			const ref = args[changed + 1];
			const asked: string[] =
				changed === -1
					? JSON.parse(
							(/related: (\[[^\]]*\])/.exec(
								fs.readFileSync(args[args.indexOf("--config") + 1], "utf8"),
							) ?? [])[1] ?? "[]",
						).map((p: string) => path.relative(cwd, p))
					: gitIn(
							cwd,
							"diff",
							"--name-only",
							ref?.startsWith("--") ? "HEAD" : ref,
						)
							.split("\n")
							.filter(Boolean);
			return `${asked
				.filter((p) => p.endsWith(".js"))
				.map((p) => p.replace(/\.js$/, ".test.js"))
				.join("\n")}\n`;
		};

		async function runSeeing(
			dir: string,
			argv: string[],
			extra: Record<string, unknown>,
		) {
			const seen = { args: [] as string[], env: {} as Record<string, string> };
			const out = sink();
			const code = await main(argv, {
				root: dir,
				execFn,
				loadEdges: () => ({}),
				renderEdges: () => ({}),
				out,
				err: sink(),
				fs: fakeFs(),
				spawnFn: (
					_bin: string,
					a: string[],
					opts: { env: Record<string, string> },
				) => {
					seen.args = a;
					seen.env = opts.env;
					return fakeChild({ code: 0 });
				},
				...extra,
			});
			return { code, ...seen, out: out.text.join("") };
		}

		it("leaves an explicit `--changed <ref>` unnarrowed, the route for taking a neighbour's commit on", async () => {
			const { dir, r } = withOwnRange("plain");
			const run = await runSeeing(dir, ["--changed", r.base], {
				sessionId: "me",
				commitLedger: buildCommitLedgerOf({ me: [r.mine], them: [r.theirs] }),
			});
			expect(run.args).toContain("theirs.test.js");
			expect(readLaunch(run.env).changedPaths).toContain("theirs.js");
		});

		it("counts the neighbour commits an explicit `--changed <ref>` takes on, and names the own-work run (#2182)", async () => {
			const dir = declaringCommands(repo(), { test: "npm run test" });
			const r = ownRange(dir);
			const run = await runSeeing(dir, ["--changed", r.base], {
				sessionId: "me",
				commitLedger: buildCommitLedgerOf({ me: [r.mine], them: [r.theirs] }),
			});
			expect(run.code).toBe(0);
			expect(run.out).toContain(
				`NEIGHBOURS' COMMITS TAKEN ON — \`--changed ${r.base}\` takes on 1 neighbour commit(s) in its range`,
			);
			expect(run.out).toContain(r.theirs.slice(0, 12));
			expect(run.out).toContain("run `npm run test` (#2182)");
		});

		it("says nothing of neighbours where the range holds none of theirs", async () => {
			const { dir, r } = withOwnRange("plain");
			const run = await runSeeing(dir, ["--changed", r.base], {
				sessionId: "me",
				commitLedger: buildCommitLedgerOf({ me: [r.mine] }),
			});
			expect(run.out).not.toContain("NEIGHBOURS' COMMITS");
		});

		describe("a bare `--changed` that selects nothing names the run testing unpushed own commits (#2182)", () => {
			const note = "UNPUSHED WORK NOT SELECTED";

			it("in the snapshot, counting the launcher's and the unledgered commit", async () => {
				const dir = declaringCommands(repoWithDeps(), { test: "npm run test" });
				const r = ownRange(dir);
				const run = await runSeeing(dir, ["--changed"], {
					sessionId: "me",
					ledger: buildLedgerOf([]),
					commitLedger: buildCommitLedgerOf({ me: [r.mine], them: [r.theirs] }),
				});
				expect(run.code).toBe(0);
				expect(run.out).toContain("Nothing to run.");
				expect(run.out).toContain(
					`${note} — \`--changed\` reads only uncommitted files, so none of your 2 unpushed commit(s) since ${r.base.slice(0, 12)} is tested here. \`npm run test\` tests them`,
				);
			});

			it("names the own-work run on the shared tree too", async () => {
				const { dir, r } = withOwnRange("plain");
				const run = await runSeeing(dir, [SHARED_FLAG, "--changed"], {
					sessionId: "me",
					commitLedger: buildCommitLedgerOf({ me: [r.mine], them: [r.theirs] }),
				});
				expect(run.out).toContain(note);
				expect(run.out).toMatch(/node \S*run-vitest\.js` tests them/);
			});

			it("not where it selects a test, nor with no unpushed commit of its own", async () => {
				const { dir, r } = withOwnRange("plain");
				fs.writeFileSync(path.join(dir, "mine.js"), "dirty\n");
				const selecting = await runSeeing(dir, [SHARED_FLAG, "--changed"], {
					sessionId: "me",
					commitLedger: buildCommitLedgerOf({ me: [r.mine], them: [r.theirs] }),
				});
				expect(selecting.args).toContain("mine.test.js");
				expect(selecting.out).not.toContain(note);
				gitIn(dir, "checkout", "--", "mine.js");
				gitIn(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
				const pushed = await runSeeing(dir, [SHARED_FLAG, "--changed"], {
					sessionId: "me",
					commitLedger: buildCommitLedgerOf({ me: [r.mine], them: [r.theirs] }),
				});
				expect(pushed.out).not.toContain(note);
			});
		});

		describe("the queue's probes, on the set the run reads (#1221)", () => {
			function untestedOwnRange(dir: string) {
				const commit = (f: string) => {
					fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
					fs.writeFileSync(path.join(dir, f), "1\n");
					gitIn(dir, "add", f);
					gitIn(dir, "commit", "-qm", f);
					return gitTrimmedIn(dir, "rev-parse", "HEAD");
				};
				gitIn(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
				const base = gitTrimmedIn(dir, "rev-parse", "HEAD");
				const mine = commit("docs/own.md");
				const theirs = commit("theirs.js");
				return { base, mine, theirs, commit };
			}

			const probe = async (
				dir: string,
				argv: string[],
				{ shared = false, ...extra }: Record<string, unknown> = {},
			) => {
				const joined = vi.fn();
				const run = await runSeeing(
					dir,
					["--queue", ...(shared ? [SHARED_FLAG] : []), ...argv],
					{
						ledger: buildLedgerOf([]),
						sessionId: "me",
						queueDir: qdir(),
						queueFs: { ...fs, writeFileSync: joined },
						queueLog: null,
						gate: () => false,
						...extra,
					},
				);
				if (joined.mock.calls.length > 0) return null;
				return (
					/--queue: (.*) reaches no test file, so this run skips the queue/.exec(
						run.out,
					)?.[1] ?? "neither queued nor skipped"
				);
			};

			it("probes a bare --changed on the tree's diff, the set its snapshot reads, not the session's own set", async () => {
				const dir = repoWithDeps();
				untestedOwnRange(dir);
				fs.writeFileSync(path.join(dir, "theirs.js"), "half-written\n");
				expect(await probe(dir, ["--changed"], { shared: true })).toBeNull();
				expect(await probe(dir, ["--changed"])).toBeNull();
			});
		});

		it.each([["a bare --changed's snapshot", ["--changed"], 0]])(
			"records the merge-base on %s, and no base on the HEAD fallback (#3660, #3678)",
			async (_route, argv, failedAdds) => {
				const based = async (pushed: boolean) => {
					const { dir, r } = withOwnRange("deps");
					if (!pushed)
						gitIn(dir, "update-ref", "-d", "refs/remotes/origin/main");
					let adds = 0;
					const run = await runSeeing(dir, argv, {
						sessionId: "me",
						ledger: buildLedgerOf([]),
						commitLedger: buildCommitLedgerOf({ me: [r.mine] }),
						execFn: (file: string, args: string[], opts: { cwd: string }) => {
							if (
								args[0] === "worktree" &&
								args[1] === "add" &&
								adds++ < failedAdds
							)
								throw new Error("worktree add failed");
							return execFn(file, args, opts);
						},
					});
					expect(run.code).toBe(0);
					return { base: r.base, recorded: readLaunch(run.env).base };
				};
				const merged = await based(true);
				expect(merged.recorded).toBe(merged.base);
				expect((await based(false)).recorded).toBeNull();
			},
		);
	});

	describe("what the refusal says, by how many files it names", () => {
		async function isolatedRefusal(paths: string[]) {
			const dir = repoWithDeps();
			for (const p of paths) fs.writeFileSync(path.join(dir, p), "new\n");
			const err = sink();
			const code = await main(["--full=coverage"], {
				root: dir,
				pid: 4264,
				sessionId: "mine",
				ledger: buildLedgerOf(paths),
				out: sink(),
				err,
				fs: fakeFs(),
				spawnFn: () => fakeChild({ code: 0 }),
			});
			expect(code).toBe(1);
			return err.text.join("");
		}

		it("hands over `git status` rather than a truncated pathspec", async () => {
			const many = Array.from(
				{ length: REFUSAL_NAMED_MAX + 4 },
				(_, i) => `f${i}.ts`,
			);
			const text = await isolatedRefusal(many);
			expect(text).toContain("and 4 more");
			expect(text).not.toContain("git commit -m");
		});

		it("names every path at exactly the cap, and truncates one past it", async () => {
			const at = Array.from(
				{ length: REFUSAL_NAMED_MAX },
				(_, i) => `f${i}.ts`,
			);
			const full = await isolatedRefusal(at);
			expect(full).not.toContain("more");
			expect(full).toContain("git commit -m");
			expect(await isolatedRefusal([...at, "over.ts"])).toContain("and 1 more");
		});

		it("never offers `-uno` as the recovery, which hides its untracked half", async () => {
			const many = Array.from({ length: 14 }, (_, i) => `f${i}.ts`);
			const text = await isolatedRefusal(many);
			expect(text).toContain("git status --porcelain`");
			expect(text).not.toContain("--porcelain -uno");
		});

		it("prints the whole commit recipe for a set it can name, quoted", async () => {
			const text = await isolatedRefusal(["a.ts", "one two.ts"]);
			expect(text).toContain(
				`git commit -m "<why, in plain language>" -- a.ts 'one two.ts'`,
			);
		});
	});
});

describe("`--adopt`, the adoption run (#1213)", () => {
	function harness(edges: Record<string, string[]> = {}) {
		const written = new Map<string, string>();
		const calls: string[][] = [];
		const fsFake = {
			readFileSync: () => "",
			writeFileSync: (f: string, text: string) => {
				written.set(f, text);
			},
			unlinkSync: (f: string) => written.delete(f),
		};
		let listed = "scripts/a.test.ts\n";
		const execFn = (_file: string, args: string[]) => {
			calls.push(args);
			if (args[0] !== "list") return "";
			if (listed === "throw") throw new Error("Unknown option `--adopt`");
			return listed;
		};
		const err: string[] = [];
		const plan = (argv: string[], render = () => ({})) =>
			expandChanged(argv, {
				root: "/repo",
				bin: "/repo/node_modules/.bin/vitest",
				execFn,
				fs: fsFake,
				probeConfig: "/tmp/probe.mts",
				loadEdges: () => edges,
				renderEdges: render,
				err: { write: (t: string) => err.push(t) },
			});
		return {
			plan,
			calls,
			written,
			fsFake,
			err,
			list: (out: string) => {
				listed = out;
			},
		};
	}

	it("selects the named paths' readers, and attests exactly those paths", () => {
		const h = harness({ "docs/x.md": ["scripts/reader.test.ts"] });
		let config = "";
		h.fsFake.writeFileSync = (_f: string, text: string) => {
			config = text;
		};
		const got = present(
			h.plan(["--adopt", "lib/a.js", "docs/x.md", "lib/a.js"]),
		);
		expect(got.changed).toEqual(["lib/a.js", "docs/x.md"]);
		expect(got.files).toEqual(["scripts/a.test.ts", "scripts/reader.test.ts"]);
		expect(got.admissible).toBe(true);
		expect(got.base).toBeNull();
		expect(got.argv).not.toContain("--adopt");
		expect(got.argv).not.toContain("lib/a.js");
		expect(config).toContain('related: ["/repo/lib/a.js","/repo/docs/x.md"]');
		const list = h.calls.find((a) => a[0] === "list");
		expect(list).toEqual(["list", "--filesOnly", "--config", "/tmp/probe.mts"]);
		expect(h.calls.some((a) => a[0] === "diff")).toBe(false);
	});

	it("removes its scratch config", () => {
		const h = harness();
		h.plan(["--adopt", "lib/a.js"]);
		expect(h.written.size).toBe(0);
	});

	it("is not admissible with another word beside it, with no path, or where the read graph will not render", () => {
		const h = harness();
		expect(h.plan(["--adopt", "lib/a.js", "-t", "foo"])?.admissible).toBe(
			false,
		);
		expect(h.plan(["--adopt"])?.admissible).toBe(false);
		expect(h.plan(["--adopt", "lib/a.js"], renderFails)?.admissible).toBe(
			false,
		);
	});

	it("throws the listing's own error where the listing throws (#2698)", () => {
		const h = harness();
		h.list("throw");
		expect(() => h.plan(["--adopt", "lib/a.js"])).toThrow(
			"--adopt could not be expanded: Unknown option `--adopt`",
		);
		expect(h.written.size).toBe(0);
	});

	it("skips the queue on an empty selection, naming the adopted path list where a diff names its base (#1016)", async () => {
		const probeConfig = path.join(mkScratchDir("adopt-probe-"), "probe.mts");
		dirs.push(path.dirname(probeConfig));
		const joined = vi.fn();
		const out: string[] = [];
		const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
		try {
			await main(["--queue", SHARED_FLAG, "--adopt", "docs/x.md"], {
				root: repo(),
				fs: fakeFs(),
				spawnFn: spawnReturning({}).spawnFn,
				execFn: () => "",
				loadEdges: () => ({}),
				renderEdges: () => ({}),
				probeConfig,
				out: { write: (line: string) => out.push(line) },
				queueDir: qdir(),
				queueFs: { ...fs, writeFileSync: joined },
				queueLog: null,
			});
		} finally {
			stdout.mockRestore();
		}
		expect(joined).not.toHaveBeenCalled();
		expect(out.join("")).toContain(
			"--queue: the adopted path list reaches no test file, so this run skips the queue",
		);
		expect(fs.existsSync(probeConfig)).toBe(false);
	});

	it("hands the spawned child the adopted paths and the gate flag, and no base", async () => {
		const h = harness();
		const { spawnFn, calls } = spawnReturning({});
		await main([SHARED_FLAG, "--adopt", "lib/a.js"], {
			root: repo(),
			expand: (argv: string[]) => h.plan(argv),
			out: { write: () => true },
			spawnFn,
		});
		const { args, env: seen } = firstCall(calls);
		expect(readLaunch(seen).admissible).toBe(true);
		expect(readLaunch(seen).changedPaths).toEqual(["lib/a.js"]);
		expect(readLaunch(seen).base).toBeNull();
		expect(args).toContain("scripts/a.test.ts");
		expect(args).not.toContain("--adopt");
	});

	async function adoptLaunch(
		argv: string[],
		loadEdges: () => Record<string, string[]>,
		{ code = 0, closed = 0 } = {},
	) {
		let shut = closed;
		const sleepFn = vi.fn(() => Promise.resolve());
		const probeConfig = path.join(mkScratchDir("adopt-queue-"), "probe.mts");
		dirs.push(path.dirname(probeConfig));
		const { spawnFn, calls } = spawnReturning({ code });
		const joined = vi.fn();
		const err: string[] = [];
		const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
		try {
			const got = await main(argv, {
				spawnFn,
				root: repo(),
				fs: fakeFs(),
				execFn: (_f: string, words: string[]) =>
					words[0] === "list" ? "scripts/a.test.ts\n" : "",
				loadEdges,
				renderEdges: () => ({}),
				probeConfig,
				out: { write: () => true },
				err: { write: (s: string) => err.push(s) },
				queueDir: qdir(),
				queueFs: { ...fs, writeFileSync: joined },
				queueLog: null,
				gate: () => (shut-- > 0 ? { limb: "count" } : null),
				sleepFn,
			});
			return {
				code: got,
				joined,
				sleepFn,
				...firstCallIfAny(calls),
				err: err.join(""),
			};
		} finally {
			stdout.mockRestore();
		}
	}

	it("waits its turn with --queue after its paths, then runs the adoption and nothing else (#2715)", async () => {
		const got = await adoptLaunch(
			["--adopt", "docs/x.md", "--queue"],
			() => ({ "docs/x.md": ["scripts/reader.test.ts"] }),
			{ closed: 2 },
		);
		expect(got.code).toBe(0);
		expect(got.joined).toHaveBeenCalledTimes(1);
		expect(got.sleepFn).toHaveBeenCalledTimes(2);
		expect(got.args).toEqual([
			"run",
			"--passWithNoTests",
			"scripts/a.test.ts",
			"scripts/reader.test.ts",
		]);
		expect(readLaunch(got.env).admissible).toBe(true);
		expect(readLaunch(got.env).changedPaths).toEqual(["docs/x.md"]);
	});

	it("refuses, spawning nothing, where the manifest cannot be read, rather than handing vitest `--adopt` (#2715)", async () => {
		for (const argv of [
			["--adopt", "docs/x.md"],
			["--adopt", "docs/x.md", "--queue"],
		]) {
			const got = await adoptLaunch(argv, () => {
				throw new Error("ENOENT");
			});
			expect(got.code, argv.join(" ")).toBe(1);
			expect(got.args, argv.join(" ")).toBeUndefined();
			expect(got.err).toContain("NARROWING FAILED, SO NOTHING RAN");
			expect(got.err).toContain("generate-test-read-edges.js");
		}
	});

	it("passes the spawned vitest's non-zero exit back", async () => {
		const got = await adoptLaunch(["--adopt", "docs/x.md"], () => ({}), {
			code: 1,
		});
		expect(got.code).toBe(1);
	});
});

describe("`--retest`, the re-run of named tests (#1860)", () => {
	const calls: string[][] = [];
	const plan = (
		argv: string[],
		render: () => Record<string, string[]> = () => ({}),
	) =>
		expandChanged(argv, {
			root: "/repo",
			bin: "/repo/node_modules/.bin/vitest",
			execFn: (_file: string, args: string[]) => {
				calls.push(args);
				return "";
			},
			fs: {
				readFileSync: () => "",
				writeFileSync: () => undefined,
				unlinkSync: () => undefined,
			},
			probeConfig: "/tmp/probe.mts",
			loadEdges: () => ({}),
			renderEdges: render,
			err: { write: () => undefined },
		});

	it("runs the named tests alone, and attests no path an unrun test reads", () => {
		calls.length = 0;
		const got = present(
			plan(["--retest", "b.test.ts", "a.test.ts", "b.test.ts"]),
		);
		expect(got.files).toEqual(["a.test.ts", "b.test.ts"]);
		expect(got.changed).toEqual([]);
		expect(got.admissible).toBe(true);
		expect(got.argv).not.toContain("--retest");
		expect(calls).toEqual([]);
	});

	it("never reads the manifest, so an unreadable one still runs the named tests rather than handing vitest `--retest` (#2715)", () => {
		const got = present(
			expandChanged(["--retest", "a.test.ts"], {
				root: "/repo",
				execFn: () => "",
				loadEdges: () => {
					throw new Error("ENOENT");
				},
				renderEdges: () => ({}),
				err: { write: () => undefined },
			}),
		);
		expect(got.argv).toEqual(["--passWithNoTests", "a.test.ts"]);
		expect(got.admissible).toBe(true);
	});

	it("is not admissible naming a word that is no test file, beside another flag, or where the read graph will not render", () => {
		expect(plan(["--retest", "a.test.ts", "lib/a.js"])?.admissible).toBe(false);
		expect(plan(["--retest", "a.test.ts", "-t", "foo"])?.admissible).toBe(
			false,
		);
		expect(plan(["--retest", "a.test.ts", "--"])?.admissible).toBe(false);
		expect(plan(["--retest", "a.test.ts"], renderFails)?.admissible).toBe(
			false,
		);
	});

	it("is never a full run, and takes the session's launch snapshot", () => {
		expect(isFullRunArgv(["--retest", "a.test.ts"])).toBe(false);
		const route = launchRoute(["--retest", "a.test.ts"], "s");
		expect(route).toMatchObject({ tree: "snapshot", source: "retest" });
	});
});

describe("the read-edge manifest a snapshot run brings up to date first (#1860)", () => {
	function trees(snapshot: string | null, shared: string | null) {
		const root = mkScratchDir("freshen-snapshot-");
		const home = mkScratchDir("freshen-home-");
		dirs.push(root, home);
		for (const [dir, text] of [
			[root, snapshot],
			[home, shared],
		] as const) {
			fs.mkdirSync(path.join(dir, "docs"), { recursive: true });
			if (text !== null) fs.writeFileSync(path.join(dir, EDGES_FILE), text);
		}
		return { root, home };
	}
	const read = (dir: string) =>
		fs.readFileSync(path.join(dir, EDGES_FILE), "utf8");
	const rendered = { "docs/a.md": ["a.test.ts"] };
	function freshen(
		at: { root: string; home: string },
		claim: () => ClaimResult = () => ({ outcome: "claimed" }),
	) {
		const out: string[] = [];
		const err: string[] = [];
		const claimed: unknown[][] = [];
		freshenManifest(() => rendered, {
			...at,
			session: "me",
			claimFn: (...args: unknown[]) => {
				claimed.push(args);
				return claim();
			},
			out: { write: (t: string) => out.push(t) },
			err: { write: (t: string) => err.push(t) },
		});
		return { out: out.join(""), err: err.join(""), claimed };
	}

	it("snapshots the read-edge extractor among the render code this process loaded (#5579)", () => {
		const home = path.resolve(__dirname, "..");
		const tree = fs.mkdtempSync(path.join(os.tmpdir(), "render-drift-"));
		fs.cpSync(
			path.join(home, "scripts", "lib"),
			path.join(tree, "scripts", "lib"),
			{
				recursive: true,
			},
		);
		expect(renderDrift(tree, home)).toBeNull();
		for (const rel of [
			"scripts/lib/read-edges-render.js",
			"scripts/lib/test-read-edges.js",
		]) {
			const file = path.join(tree, rel);
			const text = fs.readFileSync(file, "utf8");
			fs.writeFileSync(file, `${text}\n// changed\n`);
			expect(renderDrift(tree, home)).toBe(rel);
			fs.writeFileSync(file, text);
		}
		fs.rmSync(tree, { recursive: true, force: true });
	});

	it("writes both copies under the session's claim where the shared copy holds what the snapshot was given", () => {
		const at = trees("stale", "stale");
		const got = freshen(at);
		expect(read(at.root)).toContain('"docs/a.md"');
		expect(read(at.home)).toBe(read(at.root));
		expect(got.claimed).toEqual([
			[path.join(at.home, EDGES_FILE), "me", at.home],
		]);
		expect(got.out).toContain("brought up to date");
	});

	it("leaves the shared copy alone, saying so, where a neighbour's edit sits in it or the claim fails", () => {
		const edited = trees("stale", "a neighbour's edit");
		expect(freshen(edited).err).toContain(
			"holds an edit this run was not given",
		);
		expect(read(edited.home)).toBe("a neighbour's edit");
		expect(read(edited.root)).toContain('"docs/a.md"');
		const failed = trees("stale", "stale");
		expect(
			freshen(failed, () => ({
				outcome: "refused",
				why: "the arbiter exited 2",
			})).err,
		).toContain("the arbiter exited 2");
		expect(read(failed.home)).toBe("stale");
	});

	describe("against the real arbiter (#4403)", () => {
		const sb = freshSandbox();

		it("writes the shared copy and passes on the warning where a live neighbour holds it too", () => {
			const root = mkScratchDir("freshen-snapshot-");
			dirs.push(root);
			for (const dir of [root, sb.repo]) {
				fs.mkdirSync(path.join(dir, "docs"), { recursive: true });
				fs.writeFileSync(path.join(dir, EDGES_FILE), "stale");
			}
			liveSession(sb, "edges-holder");
			expect(
				buildArbiterCli(sb).cli([
					"claim",
					path.join(sb.repo, EDGES_FILE),
					"edges-holder",
				]).status,
			).toBe(0);

			const err: string[] = [];
			freshenManifest(() => rendered, {
				root,
				home: sb.repo,
				session: "edges-writer",
				out: { write: () => true },
				err: { write: (t: string) => err.push(t) },
			});
			expect(err.join("")).toContain("is also held by session");
			expect(err.join("")).toContain("edges-holder");
			expect(read(sb.repo)).toBe(read(root));
		});
	});

	it("writes nothing and takes no claim where the snapshot's copy is already current", () => {
		const at = trees("stale", "stale");
		freshen(at);
		const again = freshen(at);
		expect(again.claimed).toEqual([]);
		expect(again.out + again.err).toBe("");
	});
});

describe("the bare run takes only the touched tests (#2930)", () => {
	const touchedTemplate = defineTemplate((dir) => {
		repoTemplate.instantiate(dir);
		const files: Record<string, string> = {
			"lib/a.js": "module.exports = 1;\n",
			"lib/a.test.ts": 'import a from "./a.js";\n',
			"lib/h.js": 'module.exports = require("./a.js");\n',
			"lib/chain.test.ts": 'const h = require("./h.js");\n',
			"package.json": '{ "name": "x" }\n',
		};
		for (const [f, text] of Object.entries(files)) {
			fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
			fs.writeFileSync(path.join(dir, f), text);
		}
		const git = (...args: string[]) =>
			cp.execFileSync("git", args, {
				cwd: dir,
				stdio: "ignore",
			});
		git("add", ".");
		git("commit", "-qm", "units");
	});

	function touchedRepo() {
		const dir = mkDirOutsideRepo("runvitest-");
		dirs.push(dir);
		return touchedTemplate.instantiate(dir);
	}

	const launch = async (
		dir: string,
		edges: () => Record<string, string[]> = () => ({}),
		argv: string[] = [],
		extra: Record<string, unknown> = {},
	) => {
		const out = {
			text: "",
			write: (s: string) => {
				out.text += s;
			},
		};
		const spawned: { args: string[]; env: Record<string, string> }[] = [];
		const code = await main(argv, {
			root: dir,
			loadEdges: edges,
			renderEdges: edges,
			out,
			err: { write: () => true },
			spawnFn: (
				_bin: string,
				args: string[],
				opts: { env: Record<string, string> },
			) => {
				spawned.push({ args, env: opts.env });
				return fakeChild({ code: 0 });
			},
			...extra,
		});
		return { code, out: out.text, spawned };
	};

	const boundReaders = Array.from(
		{ length: 121 },
		(_, i) => `lib/r${String(i).padStart(3, "0")}.test.ts`,
	);
	const boundTemplate = defineTemplate((dir) => {
		touchedTemplate.instantiate(dir);
		for (const f of boundReaders)
			fs.writeFileSync(path.join(dir, f), 'import a from "./a.js";\n');
		for (const args of [
			["add", "."],
			["commit", "-qm", "readers"],
		])
			cp.execFileSync("git", args, {
				cwd: dir,
				stdio: "ignore",
			});
	});

	it("hands a selection over the bound's 120 files to the run's record with boundedFrom and every file left out, its planned count 120 (#5878)", async () => {
		const dir = mkDirOutsideRepo("runvitest-");
		dirs.push(dir);
		boundTemplate.instantiate(dir);
		fs.appendFileSync(path.join(dir, "lib/a.js"), "// edit\n");
		const { out, spawned } = await launch(dir);
		expect(spawned).toHaveLength(1);
		expect(out).toContain(
			"this work selects 122 test files, over the touched run's bound of 120",
		);
		expect(readLaunch(spawned[0].env)).toMatchObject({
			touched: true,
			resolvedFiles: 120,
			boundedFrom: 122,
			leftOut: boundReaders.slice(-2),
		});
	});

	it("launches exactly the resolved files, no transitive importer, and never widens on a dependency root", async () => {
		const dir = touchedRepo();
		fs.appendFileSync(path.join(dir, "lib/a.js"), "// edit\n");
		fs.writeFileSync(path.join(dir, "package.json"), '{ "name": "y" }\n');
		const { code, out, spawned } = await launch(dir);
		expect(code).toBe(0);
		expect(spawned).toHaveLength(1);
		const { args, env } = spawned[0];
		expect(args).toEqual([
			"run",
			"--maxWorkers=1",
			"--passWithNoTests",
			"lib/a.test.ts",
		]);
		expect(readLaunch(env)).toMatchObject({
			touched: true,
			admissible: false,
			full: null,
		});
		expect(out).toContain("TOUCHED TESTS ONLY");
		expect(out).not.toContain("ESCALATED");
	});

	it.each([
		[["lib/a.test.ts", "lib/chain.test.ts"], ["--maxWorkers=2"]],
		[Array.from({ length: 5 }, (_, i) => `lib/t${i}.test.ts`), []],
		[["-t", "foo"], []],
		[["--maxWorkers=1", "lib/a.test.ts", "lib/chain.test.ts"], []],
	])("a run of %j adds the workers flag %j (#2935)", async (argv, flag) => {
		const dir = touchedRepo();
		fs.appendFileSync(path.join(dir, "lib/a.test.ts"), "// edit\n");
		const { spawned } = await launch(dir, () => ({}), argv);
		expect(spawned).toHaveLength(1);
		const added = spawned[0].args.slice(1, 1 + flag.length);
		expect(added).toEqual(flag);
		expect(
			spawned[0].args.filter((w) => w.startsWith("--maxWorkers")),
		).toHaveLength(
			argv.some((w) => w.startsWith("--maxWorkers")) ? 1 : flag.length,
		);
	});

	it("logs a queued touched run's exit under its kind (#2935)", async () => {
		const dir = touchedRepo();
		fs.appendFileSync(path.join(dir, "lib/a.js"), "// edit\n");
		const queueLog = path.join(qdir(), "exits.jsonl");
		const { spawned } = await launch(dir, () => ({}), ["--queue"], {
			gate: () => null,
			queueDir: qdir(),
			queueLog,
		});
		expect(spawned).toHaveLength(1);
		expect(readJsonl(queueLog)).toMatchObject([
			{ reason: "opened", kind: "touched", slotFree: true },
		]);
	});

	describe("a queued touched run killed on the fake clock (#5875)", () => {
		// guess: one short kill window, the other never due, advanced twice past the first, #5875
		const KillMs = 50;
		const NeverMs = 1000 * KillMs;
		const AdvanceMs = 2 * KillMs;

		async function killedLedger(
			timers: { stall: number; ceiling: number },
			extra: Record<string, unknown> = {},
		) {
			const dir = touchedRepo();
			fs.appendFileSync(path.join(dir, "lib/a.js"), "// edit\n");
			vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
			const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
			const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
			try {
				let spawned: () => void = noop;
				const up = new Promise<void>((resolve) => {
					spawned = resolve;
				});
				const done = launch(dir, () => ({}), ["--queue"], {
					gate: () => null,
					queueDir: qdir(),
					queueLog: path.join(qdir(), "exits.jsonl"),
					spawnFn: () => {
						spawned();
						return parkedChild();
					},
					...timers,
					...extra,
				});
				await up;
				await vi.advanceTimersByTimeAsync(AdvanceMs);
				await done;
			} finally {
				vi.useRealTimers();
				stderr.mockRestore();
				stdout.mockRestore();
			}
			return readJsonl(path.join(dir, ".claude/tmp/markers/.test-runs.jsonl"));
		}

		it.each([
			["ceiling", "killed", { stall: NeverMs, ceiling: KillMs }],
			["stall", "stalled", { stall: KillMs, ceiling: NeverMs }],
		])(
			"logs one killed at the %s as touched, not bare, with its session and files",
			async (_why, verdict, timers) => {
				const ledger = await killedLedger(timers, {
					session: "killed-touched-5875",
				});
				expect(ledger).toMatchObject([
					{
						kind: "touched",
						verdict,
						session: "killed-touched-5875",
						resolvedFiles: 1,
						touchedBase: "merge-base",
						wholeSlot: false,
					},
				]);
			},
		);

		it("takes the killed run's session from the environment, as a finished marker does", async () => {
			vi.stubEnv("CLAUDE_CODE_SESSION_ID", "env-touched-5875");
			const ledger = await killedLedger({ stall: NeverMs, ceiling: KillMs });
			expect(ledger).toMatchObject([
				{ kind: "touched", session: "env-touched-5875" },
			]);
		});
	});

	it("carries no whole slot for a 200-file named run (#2935)", async () => {
		const dir = touchedRepo();
		const named = Array.from({ length: 200 }, (_, i) => `lib/t${i}.test.ts`);
		const { spawned } = await launch(dir, () => ({}), named);
		expect(readLaunch(spawned[0].env)).toMatchObject({
			resolvedFiles: 200,
			wholeSlot: false,
		});
	});

	it("falls back to same-stem siblings, said, keeping direct importers, where the read graph will not render", async () => {
		const dir = touchedRepo();
		fs.appendFileSync(path.join(dir, "lib/h.js"), "// edit\n");
		const { spawned, out } = await launch(dir, () => {
			throw new Error("render failed");
		});
		expect(spawned).toHaveLength(1);
		expect(spawned[0]?.args.at(-1)).toBe("lib/chain.test.ts");
		expect(out).toContain("FELL BACK TO SAME-STEM SIBLINGS");
		expect(out).not.toContain("ESCALATED");
	});

	describe("with a checker-only file in the session's diff (#4967)", () => {
		const Anchors = "scripts/instruction-surface-anchors.json";
		const Checker = "scripts/check-instruction-surface.test.ts";
		const Reader = "lib/reader.test.ts";
		const buildEdges = () => ({ [Anchors]: [Checker, Reader] });
		const anchorsTemplate = defineTemplate((dir) => {
			touchedTemplate.instantiate(dir);
			fs.mkdirSync(path.join(dir, "scripts"));
			for (const f of [Anchors, Checker, Reader])
				fs.writeFileSync(path.join(dir, f), "export {};\n");
			const git = (...args: string[]) =>
				cp.execFileSync("git", args, {
					cwd: dir,
					stdio: "ignore",
				});
			git("add", ".");
			git("commit", "-qm", "anchors");
		});
		function regenerated() {
			const dir = mkDirOutsideRepo("runvitest-");
			dirs.push(dir);
			anchorsTemplate.instantiate(dir);
			fs.appendFileSync(path.join(dir, Anchors), "// regenerated\n");
			return dir;
		}

		it("launches its checker test alone, says what was left to the lander and hands the list to the run's record", async () => {
			const { out, spawned } = await launch(regenerated(), buildEdges);
			expect(spawned).toHaveLength(1);
			expect(spawned[0].args.slice(-2)).toEqual(["--passWithNoTests", Checker]);
			expect(out).toContain("LEFT TO THE LANDER — 1 test file(s)");
			expect(readLaunch(spawned[0].env)).toMatchObject({
				touched: true,
				leftOut: [Reader],
			});
		});

		it("lists the reader left out on the ledger line of a run whose only selected test vitest does not collect", async () => {
			const dir = regenerated();
			fs.writeFileSync(path.join(dir, "vitest.config.ts"), "export {};\n");
			const { execFileSync } = cp;
			const { code, out, spawned } = await launch(dir, buildEdges, [], {
				execFn: (cmd: string, args: string[], opts: object) =>
					args[0] === "list" ? `${Reader}\n` : execFileSync(cmd, args, opts),
			});
			expect(code).toBe(0);
			expect(spawned).toEqual([]);
			expect(out).toContain("LEFT TO THE LANDER — 1 test file(s)");
			const ledger = path.join(dir, ".claude/tmp/markers/.test-runs.jsonl");
			expect(readJsonl(ledger).at(-1)).toMatchObject({
				kind: "touched",
				resolvedFiles: 0,
				leftOut: [Reader],
			});
		});

		it("carries an empty left-out list on a touched run that left nothing out", async () => {
			const dir = touchedRepo();
			fs.appendFileSync(path.join(dir, "lib/a.js"), "// edit\n");
			const { out, spawned } = await launch(dir);
			expect(out).not.toContain("LEFT TO THE LANDER");
			expect(readLaunch(spawned[0].env).leftOut).toEqual([]);
			expect(readLaunch(spawned[0].env).boundedFrom).toBeNull();
		});

		it("leaves a run naming its files as typed: the reader runs by name", async () => {
			const { out, spawned } = await launch(regenerated(), buildEdges, [
				Reader,
			]);
			expect(spawned).toHaveLength(1);
			expect(spawned[0].args.at(-1)).toBe(Reader);
			expect(spawned[0].args).not.toContain(Checker);
			expect(out).not.toContain("LEFT TO THE LANDER");
			expect(readLaunch(spawned[0].env).leftOut).toBeNull();
		});

		it("leaves the whole suite whole: `--full` hands vitest no file", async () => {
			const { out, spawned } = await launch(regenerated(), buildEdges, [
				`${FULL_FLAG}=other`,
			]);
			expect(spawned).toHaveLength(1);
			expect(spawned[0].args).not.toContain(Checker);
			expect(spawned[0].args).not.toContain(Reader);
			expect(out).not.toContain("LEFT TO THE LANDER");
			expect(readLaunch(spawned[0].env).leftOut).toBeNull();
		});
	});

	describe("selects from HEAD only inside a live commit-gate seat (#5320, #5273)", () => {
		function branch() {
			const dir = touchedRepo();
			const git = (...args: string[]) =>
				cp.execFileSync("git", args, {
					cwd: dir,
					stdio: "ignore",
				});
			git("update-ref", "refs/remotes/origin/main", "HEAD");
			fs.appendFileSync(path.join(dir, "lib/a.js"), "// own\n");
			git("commit", "-qam", "own");
			fs.appendFileSync(path.join(dir, "lib/chain.test.ts"), "// edit\n");
			return dir;
		}
		function tempRoot(holder: number) {
			const tmp = tmpRootWithMarkers(qdir(), {
				gates: [{ pid: holder, spawned: true }],
			});
			vi.stubEnv("TMPDIR", tmp);
			return tmp;
		}

		it("takes `head` inside a fixture gate seat: the commit's own test alone, carried on the launch", async () => {
			const dir = branch();
			tempRoot(process.pid);
			const { out, spawned } = await launch(dir);
			expect(spawned).toHaveLength(1);
			expect(spawned[0].args.slice(-1)).toEqual(["lib/chain.test.ts"]);
			expect(readLaunch(spawned[0].env)).toMatchObject({
				touched: true,
				touchedBase: "head",
			});
			expect(out).toContain("this commit's changes over HEAD");
		});

		it("records `head` on the ledger line of a gate run that selects nothing", async () => {
			const dir = branch();
			cp.execFileSync("git", ["checkout", "--", "lib/chain.test.ts"], {
				cwd: dir,
			});
			tempRoot(process.pid);
			const { spawned } = await launch(dir);
			expect(spawned).toEqual([]);
			const ledger = path.join(dir, ".claude/tmp/markers/.test-runs.jsonl");
			expect(readJsonl(ledger).at(-1)).toMatchObject({
				kind: "touched",
				touchedBase: "head",
			});
		});

		it("records `head` in a gate run's ceiling kill's scope (#5321, #5875)", async () => {
			const dir = branch();
			tempRoot(process.pid);
			await launch(dir, undefined, [], {
				spawnFn: () => parkedChild(),
				stall: 60_000,
				ceiling: 50,
			});
			expect(readFailures({ root: dir })).toMatchObject([
				{ ceilingKill: true, scope: { touchedBase: "head" } },
			]);
		});

		it("records `head` on a gate run's stall kill too (#5321)", async () => {
			const dir = branch();
			tempRoot(process.pid);
			await launch(dir, undefined, [], {
				spawnFn: () => parkedChild(),
				stall: 50,
				ceiling: 60_000,
			});
			expect(readFailures({ root: dir })).toMatchObject([
				{ stalled: true, scope: { touchedBase: "head" } },
			]);
		});

		it("takes `merge-base` with only the seat's variable set and a live seat outside its ancestry", async () => {
			const dir = branch();
			const stranger = realSpawn("sleep", ["30"], { stdio: "ignore" });
			onTestFinished(() => {
				stranger.kill();
			});
			const tmp = tempRoot(stranger.pid as number);
			vi.stubEnv("WFC_GATE_SEAT", path.join(tmp, "inherited.json"));
			const { out, spawned } = await launch(dir);
			expect(spawned).toHaveLength(1);
			expect(spawned[0].args.slice(-2)).toEqual([
				"lib/a.test.ts",
				"lib/chain.test.ts",
			]);
			expect(readLaunch(spawned[0].env)).toMatchObject({
				touchedBase: "merge-base",
			});
			expect(out).toContain("your own work since");
		});
	});

	it("runs nothing and exits 0 on an empty selection, naming the lander", async () => {
		const dir = touchedRepo();
		fs.writeFileSync(path.join(dir, "notes.md"), "untested\n");
		const { code, out, spawned } = await launch(dir);
		expect(code).toBe(0);
		expect(spawned).toEqual([]);
		expect(out).toContain("NO TOUCHED TESTS");
		expect(out).toContain("The lander runs the full suite");
		const ledger = path.join(dir, ".claude/tmp/markers/.test-runs.jsonl");
		expect(readJsonl(ledger).at(-1)).toMatchObject({
			kind: "touched",
			resolvedFiles: 0,
			touchedBase: "merge-base",
		});
	});
});

describe("the committed edges manifest", () => {
	it("refuses a manifest whose readers are not a list of paths", () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), "edges-shape-"));
		try {
			fs.mkdirSync(path.dirname(path.join(root, EDGES_FILE)), {
				recursive: true,
			});
			fs.writeFileSync(
				path.join(root, EDGES_FILE),
				JSON.stringify({ edges: { "docs/a.md": "a.test.ts" } }),
			);
			expect(() => readCommittedEdges(root)).toThrow(
				"readers that are not a list of paths",
			);
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
	});
});

describe("vitest's compile cache (#6257)", () => {
	it("sits in the run root over the caller's per-user cache, and goes with it", async () => {
		const root = repo();
		const real = fs.mkdtempSync(path.join(os.tmpdir(), "vitest-own-cache-"));
		vi.stubEnv("TMPDIR", real);
		vi.stubEnv("NODE_COMPILE_CACHE", path.join(real, "per-user"));
		let env: Record<string, string> = {};
		const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
		try {
			await main(WHOLE, {
				spawnFn: (
					_bin: string,
					_args: string[],
					opts: { env: Record<string, string> },
				) => {
					env = opts.env;
					fs.mkdirSync(env.NODE_COMPILE_CACHE);
					return fakeChild({ signal: "SIGKILL" });
				},
				root,
				killCarrier: () => true,
			});
			expect(env.NODE_COMPILE_CACHE).toBe(
				path.join(env.TMPDIR, "node-compile-cache"),
			);
			expect(path.dirname(env.TMPDIR)).toBe(real);
			expect(fs.existsSync(env.NODE_COMPILE_CACHE)).toBe(false);
		} finally {
			stdout.mockRestore();
			fs.rmSync(real, { recursive: true, force: true });
		}
	});
});

describe("the paths vitest's related walk is handed, widened over require (#6638)", () => {
	const probe = "/tmp/wfc-vitest-probe-6638.mts";

	const writer = (dir: string) => (file: string, body: string) => {
		fs.mkdirSync(path.join(dir, path.dirname(file)), { recursive: true });
		fs.writeFileSync(path.join(dir, file), body);
	};

	const relatedFor = (
		root: string,
		changed: string[],
		argv: string[] = ["--changed"],
	) => {
		const written: Record<string, string> = {};
		expandChanged(argv, {
			root,
			bin: path.join(root, "node_modules", ".bin", "vitest"),
			execFn: (file: string, args: string[], opts: ExecFileSyncOptions) => {
				if (file !== "git") return "\n";
				if (args[0] === "diff") return `${changed.join("\n")}\n`;
				if (args.includes("--others") && !args.includes("--cached")) return "";
				return cp.execFileSync(file, args, opts);
			},
			fs: {
				readFileSync: (file: string) => fs.readFileSync(file, "utf8"),
				writeFileSync: (file: string, data: string) => {
					written[file] = data;
				},
				unlinkSync: noop,
			},
			probeConfig: probe,
			loadEdges: () => ({}),
			renderEdges: () => ({}),
			err: { write: () => true },
		});
		const related = present(
			present(written[probe]).match(/related: (\[[^\]]*\])/),
		)[1];
		return (JSON.parse(present(related)) as string[]).map((p) =>
			path.relative(root, p),
		);
	};

	it("selects a test that reaches the diff only through a CommonJS require", () => {
		expect(
			relatedFor(path.resolve(import.meta.dirname, ".."), [
				"scripts/lib/shell-parse.js",
			]),
		).toContain("scripts/lib/suite-concurrency.test.ts");
	});

	it("leaves out a vitest config that imports the diff, which would select the whole suite", () => {
		const dir = repo();
		const put = writer(dir);
		put("lib/leaf.js", "module.exports = 1;\n");
		put("lib/mid.js", 'module.exports = require("./leaf.js");\n');
		put("lib/mid.test.ts", 'import "./mid.js";\n');
		put("vitest.config.ts", 'import "./lib/leaf.js";\n');
		cp.execFileSync("git", ["add", "-A"], { cwd: dir });
		const got = relatedFor(dir, ["lib/leaf.js"]);
		expect(got).toEqual(
			expect.arrayContaining(["lib/leaf.js", "lib/mid.js", "lib/mid.test.ts"]),
		);
		expect(got).not.toContain("vitest.config.ts");
	});

	it("widens an adopted path however it is spelt, relative or absolute", () => {
		const dir = repo();
		const put = writer(dir);
		put("lib/leaf.js", "module.exports = 1;\n");
		put("lib/mid.test.ts", 'import "./leaf.js";\n');
		cp.execFileSync("git", ["add", "-A"], { cwd: dir });
		for (const spelt of ["./lib/leaf.js", path.join(dir, "lib/leaf.js")])
			expect(relatedFor(dir, [], ["--adopt", spelt])).toContain(
				"lib/mid.test.ts",
			);
	});

	it("follows no comment or type-only import, which loads nothing and would chain the setup file in", () => {
		const dir = repo();
		const put = writer(dir);
		put("lib/leaf.js", "module.exports = 1;\n");
		put("lib/doc.js", '/** @typedef {import("./leaf.js").T} T */\n');
		put("lib/typed.ts", 'import type { T } from "./leaf.js";\n');
		put("lib/real.ts", 'import "./leaf.js";\n');
		cp.execFileSync("git", ["add", "-A"], { cwd: dir });
		expect(relatedFor(dir, ["lib/leaf.js"]).sort()).toEqual([
			"lib/leaf.js",
			"lib/real.ts",
		]);
	});
});
