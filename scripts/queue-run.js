#!/usr/bin/env node

const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const { caught } = require("./lib/caught.js");
const { noop } = require("./lib/noop.js");
const { childStatus } = require("./lib/signal-status.js");
const { parseOrCode } = require("./lib/cli-args.js");
const { logger } = require("./lib/entry-input.js");
const { hostRoot, worktreeRoot } = require("./lib/host-root.js");
const { makeHandedFile } = require("./lib/handed-file.mts");
const { openRunRow } = require("./lib/queued-run-row.mts");
const { originEnv } = require("./lib/run-origin.mts");
const {
	queueExitLogPath,
	queueExitLogger,
} = require("./lib/queue-exit-log.js");
const idSeam = require("./lib/session-id.js");
const { monotonicMs } = require("./lib/clock.js");
const {
	buildHostPorts,
	buildLaunchPorts,
} = require("./lib/suite-concurrency-host.js");
const {
	asPytestRun,
	readPytestScript,
	hasNamedTestFiles,
	isNativeRun,
	isQueueable,
	queueRunOf,
	suiteLaunchKind,
} = require("./lib/suite-launch.js");
const {
	SEAT_ENV,
	heldMarker,
	queueSeat,
	queuedRunnerPeakMb,
	readSlotPlace,
} = require("./lib/suite-queue.js");
const { captureRun, joinOrSeat, readJoinKey } = require("./lib/tsc-join.js");
const { unwrapArgv } = require("./lib/shell-parse.js");
const { SUITE_NOT_RUN_EXIT } = require("./lib/suite-output.js");
const {
	TSC_SLOT_ENV,
	capKillWhy,
	coldLaunch,
	memoryDenial,
	tscDenial,
	tscLaunch,
} = require("./lib/tsc-slot.js");
const { isCapped } = require("./lib/part-suite-peak.js");
const {
	PEAK_FD,
	buildMeasuredArgv,
	hasScratchOperand,
	peakMbOf,
	recordTscPeak,
} = require("./lib/tsc-peak.js");
const { oomKillsOf } = require("./lib/cgroup-files.mts");
const { tscPeakLogPath } = require("./lib/tsc-charge.mts");
const { browserPeakLogPath } = require("./lib/browser-charge.mts");
const {
	checkNameOf,
	isBrowserPid,
	recordBrowserPeak,
} = require("./lib/browser-peak.mts");
const { BROWSER_SLOT_ENV } = require("./lib/browser-slot.mts");
const { drawingPhrase, queueDirOf } = require("./lib/queue-kinds.mts");
const {
	LARGE_SLOT_ENV,
	NO_WORSE_METHOD,
	parseCapMb,
} = require("./lib/large-slot.mts");
const { readTotalMb } = require("./lib/meminfo.js");
const { chargeMb: launchChargeMb } = require("./lib/launch-charge.js");
const { NAMED_FILES_WEIGHT } = require("./lib/suite-bounded.js");
const { largestCapMb, rungMb } = require("./lib/suite-ladder.js");
const { readWindowsRecorded } = require("./lib/windows-memory.js");
const { writeFd } = require("./lib/write-fd.js");
const {
	GATE_ENV,
	GATE_ROLE,
	GATE_SELECTION_ENV,
	appendGateRun,
	gatePositionLine,
	gateRepoName,
	gateRunLogPath,
	gateSeatChargeMb,
	isInSuite,
	measuredGatePeak,
	readGateRunsAt,
	readGateSelection,
	startGatePids,
	wholeRunPeakMb,
} = require("./lib/gate-seat.js");
const runCap = () => require("./lib/run-cap.mts");
const { withMergeParents } = require("./lib/merge-heads.js");
const { scrubbedGitEnv } = require("./lib/git.js");
const {
	announceSnapshot,
	buildSnapshot,
	fallbackLine,
	inSnapshot,
	launchRootEnv,
	openPinned,
} = require("./lib/launch-snapshot.mts");
const {
	mapPathTokens,
	readPathVars,
	readSnapshotRoot,
} = require("./lib/live-tree-words.mts");
const { deref } = require("./lib/deref.js");
const { QUEUE_RUNNER, recordRun } = require("./lib/in-flight-runs.js");
const {
	CEILING_CLOSE,
	armCeiling,
	ceilingHeadline,
	ceilingMs,
	carrierUnkilled,
	killCarrying,
	killGroup,
	killTree,
} = require("./lib/suite-ceiling.js");
const { endSignalledGate } = require("./lib/signalled-tree.mts");

const LABEL = QUEUE_RUNNER;
const USAGE = `Usage: node ${path.join("scripts", "queue-run.js")} [--seat | --tsc | --browser | --large <MiB> | --gate --tree <sha>] -- <command…>
Waits for a suite slot in the shared queue, then runs <command>: a node --test,
pytest or a Python test file (under coverage run too), npm run test:py, a declared
suiteRunners script, or a package test script that does not run run-vitest.js,
by node --run or npm (workflow-core#1776). A session's
command runs in a snapshot of the tree as it stood at launch; one naming a
gitignored path the snapshot does not link, a relative path leading outside
the tree, or an unexpanded shell variable or substitution runs on the live
tree (workflow-core#8402).
  --seat  wait once as a part-suite, then run <command>, a driver such as a
          mutation loop, whose \`run-vitest.js <file> --queue\` runs skip the
          queue and wait on the memory rung alone (workflow-core#2918)
  --tsc   wait for the machine-wide type-check slot, then run <command>, a
          type-check such as \`tsc --noEmit\` (workflow-core#3163)
  --browser
          wait, however long it takes, until memory has room for the
          command's measured peak, then run <command>, a check that opens a
          browser and is no test suite; it takes no suite slot (workflow-core#8575)
  --large <MiB>
          for one job that cannot be split and needs more than a session's
          memory bound: wait, however long it takes, until memory has room for
          the whole cap and no other large job runs, then run <command> in a
          scope of its own capped at <MiB> (workflow-core#8747)
  --gate  wait for the whole-suite slot as a commit gate, never refused at the
          wait bound, then run <command>, the repo's declared test command,
          under the suite ceiling (workflow-core#5274), recorded against --tree, the sha
          of the tree it tests (workflow-core#5448)`;

const REFUSALS = {
	queued: "the command is already a queue-run.js launch.",
	vitest:
		"the command is a vitest launch, whose queue is run-vitest.js's `--queue`.",
	none: "the command runs no suite the cap counts, so there is no slot to wait for. A host's own runner script is declared under `suiteRunners` in .claude/workflow-core.json.",
};

const SEAT_REFUSAL =
	"--seat runs a driver whose suites are `run-vitest.js <file> --queue` runs, and this command is a suite itself; queue it without --seat.";

const TSC_REFUSAL =
	"--tsc holds the type-check slot, and this command is a suite; queue it without --tsc.";

const BROWSER_REFUSAL =
	"--browser waits for memory alone, and this command is a suite; queue it without --browser.";

const LARGE_REFUSAL =
	"--large runs one job under a memory cap of its own, and this command is a suite; queue it without --large.";

/** @param {number} peakMb */
const buildTscWaitText = (peakMb) => ({
	waiting: `waiting for the type-check slot: a \`tsc\` running, a suite starting (workflow-core#3203), or MemAvailable, less what running ${drawingPhrase("tsc")} have yet to draw (workflow-core#3416), under its ~${rungMb(peakMb)} MB rung, or the Windows-memory hold standing (workflow-core#4557)`,
	cap: "one `tsc` runs at a time (workflow-core#3163)",
	traceLimbs: true,
});

/**
 * @param {number} climbMb
 * @param {number} peakMb
 */
function tscGate(climbMb, peakMb) {
	const log = logger(LABEL);
	const ports = buildHostPorts(hostRoot(), log);
	const rows = ports.psRows();
	if (rows === null) log("ps unreadable — the type-check slot read as free");
	const { mb, windows } = readMemory(ports, log, "the type-check slot");
	return tscDenial(rows, mb, climbMb, { windows, peakMb });
}

/**
 * @param {ReturnType<typeof buildHostPorts>} ports
 * @param {ReturnType<typeof logger>} log
 * @param {string} what
 */
function readMemory(ports, log, what) {
	const mb = ports.availableMb();
	if (mb === null) log(`MemAvailable unreadable — ${what}'s rung unread`);
	return { mb, windows: readWindowsRecorded(ports.windowsMemory, log, what) };
}

const SEAT_WEIGHT = { resolvedFiles: 1, wholeSlot: false };

const PART_GATE = { gateWeight: NAMED_FILES_WEIGHT, part: true };

/**
 * @param {string[]} words
 * @returns {string}
 */
function classify(words) {
	const log = logger(LABEL);
	try {
		return readingOf(words, buildLaunchPorts({ root: hostRoot(), log }));
	} catch (e) {
		log(`suite-launch reading threw — taken unread: ${caught(e).message}`);
		return "unread";
	}
}

/**
 * @param {string[]} words
 * @param {import("./lib/suite-launch.js").LaunchPorts} ports
 * @returns {string}
 */
function readingOf(words, ports) {
	const readings = unwrapArgv(words).map(({ words: inner }) =>
		runReading(inner, ports),
	);
	return READING_RANK.find((r) => readings.includes(r)) ?? "none";
}

const READING_RANK = ["vitest", "queued", "queue"];

/**
 * @param {string[]} inner
 * @param {import("./lib/suite-launch.js").LaunchPorts} ports
 * @returns {string}
 */
function runReading(inner, ports) {
	if (inner.length === 0) return "none";
	if (isQueueable(inner, ports)) return "queue";
	const queueRun = queueRunOf(inner);
	if (queueRun) {
		const reading = readingOf(queueRun.command, ports);
		return reading === "queue" ? "queued" : reading;
	}
	const launch = suiteLaunchKind(inner, ports);
	return launch && VITEST_KINDS.includes(launch.kind) ? "vitest" : "none";
}

const VITEST_KINDS = ["npm-vitest", "npm-watch", "wrapper"];

/**
 * @param {string[]} words
 * @returns {string | null}
 */
function plainRefusal(words) {
	const reading = classify(words);
	if (reading === "unread" || reading === "queue") return null;
	return (
		REFUSALS[/** @type {keyof typeof REFUSALS} */ (reading)] ?? REFUSALS.none
	);
}

/**
 * @param {string} why
 * @returns {(words: string[]) => string | null}
 */
const suiteRefusedWith = (why) => (words) => {
	const reading = classify(words);
	return reading === "unread" || reading === "none" ? null : why;
};

/**
 * @typedef {{ write: (s: string) => unknown }} Out
 * @typedef {{ setEncoding: (encoding: BufferEncoding) => unknown, on: (event: "data", fn: (text: string) => void) => unknown }} ChildStream
 * @typedef {object} QueueChild
 * @property {number} [pid]
 * @property {ChildStream | null} stdout
 * @property {ChildStream | null} stderr
 * @property {readonly unknown[]} [stdio]
 * @property {(signal: NodeJS.Signals) => unknown} kill
 * @property {(signal: NodeJS.Signals) => void} [passSignal]
 * @property {{ (event: "spawn", fn: () => void): unknown,
 *   (event: "error", fn: (error: Error) => void): unknown,
 *   (event: "exit" | "close", fn: (code: number | null, signal: NodeJS.Signals | null) => void): unknown }} once
 * @typedef {(command: string, args: string[], options: import("node:child_process").SpawnOptions) => QueueChild} SpawnQueued
 * @typedef {import("./lib/suite-queue.js").QueuedLaunchOptions & Parameters<typeof heldMarker>[1] & {
 *   spawnFn?: SpawnQueued,
 *   signals?: { on: (signal: NodeJS.Signals, fn: () => void) => unknown },
 *   exit?: (code: number) => void,
 *   queueLog?: string | null,
 *   sessionId?: string | null,
 *   err?: Out,
 *   tscLaunch?: import("./lib/tsc-slot.js").TscLaunch,
 *   tscScope?: boolean,
 *   largeScope?: boolean,
 *   largeCapMb?: number,
 *   tscPeakLog?: string | null,
 *   gateChargeMb?: number,
 *   gateLog?: string | null,
 *   capLogs?: Partial<Omit<import("./lib/run-cap.mts").CapLogs, "gateLog">>,
 *   runStore?: string,
 *   ticket?: number | null,
 *   treeSample?: (pid: number) => { kb: number, pids: number[] },
 *   gatePidsDir?: string,
 *   budgetNotice?: typeof import("./lib/budget-notice.mts").readBudgetNotice,
 *   schedule?: Parameters<typeof armCeiling>[0]["schedule"],
 *   signalGraceMs?: number,
 *   sampleMs?: number,
 *   inSuite?: () => boolean,
 *   shortGate?: (climbMb: number, peakMb: number) => ReturnType<typeof memoryDenial>,
 *   browserChargeMb?: number,
 *   browserPeakLog?: string | null,
 *   isBrowser?: (pid: number) => boolean,
 *   tree?: string,
 *   stdout?: Out,
 *   worktree?: { toplevel: string, cwd: string },
 *   ledgerRoot?: string | null,
 *   snapshotOwner?: number | null,
 * }} Options
 *
 * @typedef {{ root: string, cwd: string, tree: import("./lib/launch-snapshot.mts").PinnedTree, drop: () => void }} Pin
 * @typedef {{ cwd: string, env: NodeJS.ProcessEnv }} Place
 * @typedef {{ dir: string, place: Place, words: string[], teardown: () => void }} Pinned
 */

/** @type {SpawnQueued} */
const spawnQueued = spawn;

/** @param {Options} options */
const sessionOf = (options) =>
	options.sessionId === undefined ? idSeam.fromEnv() : options.sessionId;

/** @type {Out} */
const STDERR = { write: (s) => writeFd(2, s) };

/** @type {Out} */
const STDOUT = { write: (s) => writeFd(1, s) };

/**
 * @param {number|null} code
 * @param {NodeJS.Signals|null} signal
 * @returns {number}
 */
function exitStatus(code, signal) {
	return childStatus(code, signal, 1);
}

/** @typedef {keyof typeof SLOT_KINDS} Slot */

/** @typedef {import("./lib/suite-queue.js").QueueSeat["stamps"]} Stamps */

/** @param {object} gate */
const waitOn = (gate) => () => gate;

const refusedRun = () => SUITE_NOT_RUN_EXIT;

/**
 * @typedef {{
 *   queue: Options,
 *   join: NonNullable<Parameters<typeof queueSeat>[0]>["join"],
 *   wait: (stamps: Stamps) => object,
 *   refused: (err: Out) => number,
 *   exitExtra?: { chargeMb: number, warm: boolean },
 *   sayPlace: () => void,
 *   start: (words: string[], launch: Launch) => QueueChild,
 *   joining?: Omit<import("./lib/tsc-join.js").Joining, "logExit" | "signals">,
 *   retry?: () => { options: Options, why: string } | null,
 *   runShape?: import("./lib/queued-run-row.mts").RunShape,
 * }} SlotWait
 *
 * @typedef {{
 *   seat: ReturnType<typeof queueSeat>,
 *   options: Options,
 *   err: Out,
 *   finish: (code: number) => void,
 *   peakFd?: boolean,
 *   settles?: () => boolean,
 *   row?: import("./lib/queued-run-row.mts").QueuedRunRow | null,
 *   place?: Place,
 * }} Launch
 */

const sayNoPlace = noop;

/**
 * @param {string | null} handed
 * @returns {SlotWait["start"]}
 */
const handing = (handed) => (words, launch) =>
	spawnCommand(words, { handed, ...launch });

/**
 * @param {Options} options
 * @returns {SlotWait}
 */
const buildSeatWait = (options) => ({
	queue: options,
	join: { ...options, weight: SEAT_WEIGHT },
	wait: waitOn({ gateWords: [], gateWeight: SEAT_WEIGHT, part: true }),
	refused: refusedRun,
	sayPlace: sayNoPlace,
	start: handing(SEAT_ENV),
});

/**
 * @param {Options} options
 * @param {string[]} words
 * @returns {SlotWait}
 */
function buildTscWait(options, words) {
	const queue = {
		...options,
		queueDir: options.queueDir ?? queueDirOf("tsc"),
	};
	const dir = options.worktree?.cwd ?? process.cwd();
	const { managerAnswersOnce } = require("./lib/user-scope.js");
	const scoped = options.tscScope ?? managerAnswersOnce();
	const launched = options.tscLaunch ?? tscLaunch(dir, words, { scoped });
	const { chargeMb } = launched;
	const gate = {
		gate:
			options.gate ??
			((/** @type {number} */ climbMb) => tscGate(climbMb, chargeMb)),
		...buildTscWaitText(chargeMb),
	};
	/** @type {SlotWait} */
	const plain = {
		queue,
		join: { ...queue, chargeMb },
		wait: waitOn(gate),
		refused: refusedRun,
		exitExtra: { chargeMb, warm: launched.warm },
		sayPlace: sayNoPlace,
		start: handing(TSC_SLOT_ENV),
	};
	const key = readJoinKey(words, options.worktree);
	const slotted = key ? withJoining(plain, options, key) : plain;
	const capKill = { killed: false };
	return {
		...slotted,
		start: scoped
			? measuring(slotted.start, options, launched, capKill)
			: slotted.start,
		retry: () => {
			if (!capKill.killed) return null;
			const cold = coldLaunch(launched);
			return {
				options: { ...options, tscLaunch: cold },
				why: capKillWhy(launched.capMb, cold.chargeMb),
			};
		},
	};
}

/**
 * @param {SlotWait["start"]} start
 * @param {Options} options
 * @param {import("./lib/tsc-slot.js").TscLaunch} launched
 * @param {{ killed: boolean }} capKill
 * @returns {SlotWait["start"]}
 */
const measuring =
	(start, options, { warm, capMb, ...launched }, capKill) =>
	(words, launch) => {
		const wall = options.clock ?? Date.now;
		const startedAt = wall();
		let spawned = false;
		let text = "";
		const capKilled = () => capMb !== null && oomKillsOf(text) > 0;
		const child = start(buildMeasuredArgv(words, capMb), {
			...launch,
			peakFd: true,
			settles: () => !capKilled(),
			finish: (code) => {
				capKill.killed = capKilled();
				try {
					if (spawned)
						notePeak(options, launch.err, {
							...launched,
							words,
							text,
							cold: !warm,
							capMb,
							capKilled: capKill.killed,
							code,
							wallS: Math.round((wall() - startedAt) / 1000),
						});
				} finally {
					launch.finish(code);
				}
			},
		});
		child.once("spawn", () => {
			spawned = true;
		});
		readReport(child, (t) => {
			text += t;
		});
		return child;
	};

/**
 * @param {QueueChild} child
 * @param {(text: string) => void} hear
 */
function readReport(child, hear) {
	const fd = /** @type {ChildStream | null | undefined} */ (
		child.stdio?.[PEAK_FD]
	);
	fd?.setEncoding("utf8");
	fd?.on("data", hear);
}

/**
 * @param {Options} options
 * @param {Out} err
 * @param {{ words: string[], chargeMb: number, text: string, cold: boolean, major: number | null, capMb: number | null, capKilled: boolean, code: number, wallS: number }} reading
 */
function notePeak(options, err, { words, text, ...reading }) {
	const peakMb = peakMbOf(text);
	if (peakMb === null) {
		err.write(
			`${LABEL}: this type-check's memory peak would not read from its scope, so it is not recorded (workflow-core#6022).\n`,
		);
		return;
	}
	if (hasScratchOperand(words)) {
		err.write(
			`${LABEL}: this type-check runs a scratch project or script under .claude/tmp/, so its ${peakMb} MB peak is not logged against the charge (workflow-core#6091).\n`,
		);
		return;
	}
	const file =
		options.tscPeakLog === undefined
			? tscPeakLogPath(hostRoot())
			: options.tscPeakLog;
	const landed = recordTscPeak(file, {
		at: new Date((options.clock ?? Date.now)()).toISOString(),
		session: sessionOf(options),
		peakMb,
		...reading,
		command: words.join(" "),
	});
	if (!landed && file)
		err.write(
			`${LABEL}: this type-check's ${peakMb} MB peak was not logged to ${file}, so the charge check will not count it (workflow-core#6022).\n`,
		);
}

/**
 * @param {SlotWait} plain
 * @param {Options} options
 * @param {import("./lib/tsc-join.js").JoinKey} key
 * @returns {SlotWait}
 */
function withJoining(plain, options, key) {
	const { queue } = plain;
	const session = sessionOf(options);
	const pid = options.pid ?? process.pid;
	const asked = {
		wall: (options.clock ?? Date.now)(),
		mono: (options.monoClock ?? monotonicMs)(),
	};
	const where = {
		...queue,
		pid,
		queueDir: queue.queueDir ?? queueDirOf("tsc"),
		out: options.out ?? process.stderr,
		label: LABEL,
	};
	return {
		...plain,
		join: {
			...plain.join,
			holder: { ...key, session },
			clock: () => asked.wall,
		},
		start: (startWords, launch) =>
			spawnCommand(startWords, {
				handed: TSC_SLOT_ENV,
				...launch,
				capture: captureRun(where),
			}),
		joining: {
			...where,
			session,
			key,
			asked,
			...(options.clock ? { wallClock: options.clock } : {}),
			stdout: options.stdout ?? STDOUT,
			err: options.err ?? STDERR,
			exitStatus,
		},
	};
}

/**
 * @param {ReturnType<typeof unwrapArgv>} unwrapped
 * @param {import("./lib/suite-launch.js").LaunchPorts} ports
 * @param {(words: string[]) => string[]} asRun
 */
function lineInTurn(unwrapped, ports, asRun) {
	const lines = new Set(unwrapped.map((u) => u.launched?.text));
	const [script] = lines;
	if (lines.size !== 1 || script === undefined) return null;
	const inTurn = require("./lib/shell-chain.mts").testsInTurn(script, {
		isTest: (/** @type {string[]} */ w) => isQueueable(asRun(w), ports),
		isNamed: (/** @type {string[]} */ w) =>
			hasNamedTestFiles(asRun(w), ports.runners),
		isRoot: (/** @type {string} */ dir) => path.resolve(dir) === hostRoot(),
	});
	return inTurn && { inTurn: inTurn.map(asRun) };
}

/**
 * @param {Options} options
 * @param {string[]} words
 */
function buildRunReader(options, words) {
	const unwrapped = unwrapArgv(words);
	const dir = path.resolve(options.worktree?.cwd ?? process.cwd());
	const moved = unwrapped.some(
		({ words: [command, to = ""] }) =>
			(command === "cd" || command === "pushd") &&
			path.resolve(dir, to) !== dir,
	);
	const ports = buildLaunchPorts({ root: dir, log: logger(LABEL) });
	return {
		unwrapped,
		/** @param {string[]} inner */
		asRun: (inner) => (moved ? inner : asPytestRun(inner, ports)),
		/** @param {string[]} inner */
		suiteWords: (inner) =>
			!moved && readPytestScript(inner, ports) ? ["pytest"] : inner,
	};
}

/**
 * @param {Options} options
 * @param {string[]} words
 * @returns {SlotWait}
 */
function buildOtherWait(options, words) {
	const { unwrapped, asRun } = buildRunReader(options, words);
	const charges = unwrapped.flatMap(({ words: inner }) => {
		const mb = queuedRunnerPeakMb(asRun(inner));
		return mb === undefined ? [] : [mb];
	});
	const chargeMb = charges.length > 0 ? Math.max(...charges) : undefined;
	const charged = chargeMb === undefined ? options : { ...options, chargeMb };
	const read = otherRunShape(words, asRun);
	const { shape } = read;
	const part = shape === "part";
	const named =
		read.shape === "part" && read.run && "one" in read.run
			? read.run.one
			: null;
	const capped = buildCappedReads(
		shape === null ? null : readCapOf(options, read),
	);
	/** @type {SlotWait["start"]} */
	const start = (startWords, launch) => {
		const admission = capped.admission();
		return isCapped(admission)
			? startCapped(startWords, launch, admission, part ? "named" : "whole")
			: spawnCommand(startWords, { handed: null, ...launch });
	};
	return {
		queue: options,
		join: part ? { ...charged, weight: NAMED_FILES_WEIGHT } : charged,
		wait: waitOn(
			shape === null ? {} : { ...(part ? PART_GATE : {}), ...capped.reads },
		),
		refused: refusedRun,
		sayPlace: sayNoPlace,
		runShape: shape ?? "unrecognised",
		start: named === null ? start : samplingPeak(start, options, named),
	};
}

/**
 * @param {number | null} capMb
 */
function buildCappedReads(capMb) {
	/** @type {import("./lib/part-suite-peak.js").PartAdmission | undefined} */
	let admission;
	return {
		reads: {
			...(capMb === null ? {} : { gateCapMb: capMb }),
			onAdmission: (
				/** @type {import("./lib/part-suite-peak.js").PartAdmission} */ a,
			) => {
				admission = a;
			},
		},
		admission: () => admission,
	};
}

/**
 * @param {string[]} words
 * @param {Launch} launch
 * @param {import("./lib/part-suite-peak.js").PartAdmission} admission
 * @param {"named" | "whole"} kind
 */
function startCapped(words, launch, admission, kind) {
	const memory = openCapRecord(words, launch, admission, kind);
	if (!memory) return spawnCommand(words, { handed: null, ...launch });
	const child = spawnCommand(words, {
		handed: null,
		...launch,
		finish: (code) => {
			try {
				memory.stop();
			} finally {
				launch.finish(code);
			}
		},
	});
	memory.setMain(child.pid ?? null);
	return child;
}

/**
 * @param {string[]} words
 * @param {{ options: Options, err: Out }} launch
 * @param {import("./lib/part-suite-peak.js").PartAdmission} admission
 * @param {"named" | "whole"} kind
 * @returns {import("./lib/run-memory.js").Sampler | null}
 */
function openCapRecord(words, { options, err }, admission, kind) {
	const { startSampler } = require("./lib/run-memory.js");
	const { runStore } = options;
	try {
		return startSampler(
			{
				session: sessionOf(options),
				kind,
				argv: words,
				files: [],
				fileCount: 0,
				repo: gateRepoName() ?? path.basename(hostRoot()),
				mode: admission.mode,
				admission,
			},
			runStore === undefined ? {} : { dir: runStore },
		);
	} catch (e) {
		err.write(
			`${LABEL}: the capped run's memory record would not start — the peak tripwire will not count it live (workflow-core#5812): ${caught(e).message}\n`,
		);
		return null;
	}
}

/** @param {Options} options */
const gateLogOf = (options) =>
	options.gateLog === undefined ? gateRunLogPath() : options.gateLog;

/** @param {Options} options */
const capLogsOf = (options) => ({
	...runCap().capLogPaths(),
	...(options.capLogs ?? {}),
	gateLog: gateLogOf(options),
});

/**
 * @param {Options} options
 * @param {OtherRunShape} read
 */
function readCapOf(options, read) {
	const at = {
		repo: gateRepoName(),
		root: hostRoot(),
		now: (options.clock ?? Date.now)(),
		log: logger(LABEL),
	};
	const logs = capLogsOf(options);
	const part = read.shape === "part" ? read.run : null;
	if (part && "inTurn" in part)
		return runCap().readChainCapMb(part.inTurn, logs, at);
	return runCap().readRunCapMb(part?.one ?? null, logs, at);
}

/**
 * @param {NonNullable<Options["treeSample"]>} readTree
 * @param {(pids: number[]) => void} [see]
 */
function buildTreeReads(readTree, see) {
	/** @type {string[]} */
	const unread = [];
	return {
		treePss: (/** @type {number} */ pid) => {
			try {
				const sample = readTree(pid);
				see?.(sample.pids);
				return sample.kb;
			} catch (error) {
				unread.push(caught(error).message);
				return 0;
			}
		},
		unreadCount: () => unread.length,
		firstUnread: () => unread[0] ?? null,
	};
}

/** @typedef {{ code: number, peakKb: number, samples: number, unread: string | null }} TreePeak */

/**
 * @param {SlotWait["start"]} start
 * @param {Options} options
 * @param {{ ms: number, see?: (pids: number[]) => void, note: (err: Out, peak: TreePeak) => void }} sampling
 * @returns {SlotWait["start"]}
 */
const samplingTree =
	(start, options, { ms, see, note }) =>
	(words, launch) => {
		const { readTreeSample, sampleTreePeak } = require("./lib/admission.js");
		const samples = buildTreeReads(options.treeSample ?? readTreeSample, see);
		/** @type {ReturnType<typeof sampleTreePeak> | undefined} */
		let sampler;
		const child = start(words, {
			...launch,
			finish: (code) => {
				try {
					note(launch.err, {
						code,
						...(sampler?.stop() ?? { peakKb: 0, samples: 0 }),
						unread: samples.firstUnread(),
					});
				} finally {
					launch.finish(code);
				}
			},
		});
		child.once("spawn", () => {
			sampler = sampleTreePeak(child.pid, {
				ms: options.sampleMs ?? ms,
				treePss: samples.treePss,
			});
		});
		return child;
	};

/**
 * @param {SlotWait["start"]} start
 * @param {Options} options
 * @param {string[]} named
 */
const samplingPeak = (start, options, named) =>
	samplingTree(start, options, {
		ms: require("./lib/run-memory.js").SAMPLE_MS,
		note: (err, peak) => noteNamedPeak(options, err, { named, ...peak }),
	});

/**
 * @param {SlotWait["start"]} start
 * @param {Options} options
 * @param {{ check: string, chargeMb: number, command: string, waitS: number }} launched
 */
function samplingBrowser(start, options, launched) {
	const isBrowser = options.isBrowser ?? isBrowserPid;
	const wall = options.clock ?? Date.now;
	const startedAt = wall();
	let opened = false;
	return samplingTree(start, options, {
		ms: require("./lib/admission.js").TREE_PEAK_SAMPLE_MS,
		see: (pids) => {
			opened ||= pids.some(isBrowser);
		},
		note: (err, { code, peakKb, unread }) => {
			if (unread === null && !opened) return;
			const file =
				options.browserPeakLog === undefined
					? browserPeakLogPath(hostRoot())
					: options.browserPeakLog;
			const landed =
				unread === null &&
				recordBrowserPeak(file, {
					at: new Date(wall()).toISOString(),
					session: sessionOf(options),
					...launched,
					peakMb: Math.round(peakKb / 1024),
					code,
					wallS: Math.round((wall() - startedAt) / 1000),
				});
			if (!landed)
				sayUnrecorded(err, file, {
					whose: launched.check,
					unread,
					later: "a later run will not be charged on it (workflow-core#8575)",
				});
		},
	});
}

/**
 * @param {Options} options
 * @param {Out} err
 * @param {{ named: string[] } & TreePeak} reading
 */
function noteNamedPeak(options, err, { named, code, peakKb, samples, unread }) {
	const peakMb = Math.round(peakKb / 1024);
	const sawOnlySpawn = samples < 2;
	if (unread === null && (sawOnlySpawn || peakMb === 0)) return;
	const file = capLogsOf(options).namedRunLog;
	const landed =
		unread === null &&
		runCap().recordNamedRun(file, named, {
			at: new Date((options.clock ?? Date.now)()).toISOString(),
			session: sessionOf(options),
			peakMb,
			code,
		});
	if (!landed)
		sayUnrecorded(err, file, {
			whose: "this run",
			unread,
			later: "a later run of its files will not be charged on it (workflow-core#8530)",
		});
}

/**
 * @param {Out} err
 * @param {string | null} file
 * @param {{ whose: string, unread: string | null, later: string }} said
 */
function sayUnrecorded(err, file, { whose, unread, later }) {
	if (file)
		err.write(
			`${LABEL}: ${whose}'s memory peak was not recorded (${unread ?? `${file} would not take it`}), so ${later}.\n`,
		);
}

/** @typedef {{ one: string[] } | { inTurn: string[][] } | null} PartRun */
/** @typedef {{ shape: "part", run: PartRun } | { shape: "whole" | null }} OtherRunShape */

/**
 * @param {string[]} words
 * @param {(words: string[]) => string[]} asRun
 * @returns {OtherRunShape}
 */
function otherRunShape(words, asRun) {
	const log = logger(LABEL);
	try {
		const ports = buildLaunchPorts({ root: hostRoot(), log });
		const unwrapped = unwrapArgv(words).filter((u) => u.words.length > 0);
		const launches = unwrapped.map(({ words: inner }) => asRun(inner));
		const runs = launches.filter((inner) => isQueueable(inner, ports));
		if (runs.length === 0) return { shape: null };
		if (runs.every((r) => hasNamedTestFiles(r, ports.runners)))
			return {
				shape: "part",
				run:
					launches.length === 1
						? { one: launches[0] ?? [] }
						: lineInTurn(unwrapped, ports, asRun),
			};
		return { shape: runs.every(isNativeRun) ? "whole" : null };
	} catch (e) {
		log(`suite-launch reading threw — taken whole: ${caught(e).message}`);
		return { shape: null };
	}
}

/**
 * @param {Options} options
 * @param {string[]} words
 * @returns {SlotWait}
 */
function buildGateWait(options, words) {
	const session = sessionOf(options);
	const holder = {
		repo: gateRepoName(),
		session,
		command: words.join(" "),
	};
	const { tree } = options;
	if (tree === undefined)
		throw new Error(
			"a gate seat's wait needs the --tree its run is recorded against",
		);
	const err = options.err ?? STDERR;
	const clock = options.monoClock ?? monotonicMs;
	const started = clock();
	const sleep =
		options.sleepFn ??
		((/** @type {number} */ ms) =>
			new Promise((resolve) => setTimeout(resolve, ms)));
	let said = "";
	const sayPlace = () => {
		const place = readSlotPlace(options);
		const key = `${place.position} ${place.holder?.pid ?? ""}`;
		if (key === said) return;
		said = key;
		err.write(
			gatePositionLine({
				...place,
				waitedS: Math.round((clock() - started) / 1000),
			}),
		);
	};
	const runs = readGateRuns(options, err);
	const peak = runs === null ? null : measuredGatePeak(runs, holder);
	const shortMb = peak?.short ? peak.peakMb : null;
	const capped = buildCappedReads(
		runs === null ? null : wholeRunPeakMb(runs, holder.repo),
	);
	const unbounded = {
		timeoutMs: Number.POSITIVE_INFINITY,
		cap: "one whole suite runs at a time (workflow-core#2680)",
		sleepFn: (/** @type {number} */ ms) => {
			sayPlace();
			return sleep(ms);
		},
	};
	const seat = { ...options, role: GATE_ROLE, holder };
	return {
		queue: options,
		join:
			shortMb === null
				? {
						...seat,
						chargeMb:
							peak?.peakMb ?? options.gateChargeMb ?? readGateChargeMb(err),
					}
				: { ...seat, chargeMb: shortMb, weight: NAMED_FILES_WEIGHT },
		wait: () =>
			shortMb === null
				? {
						...unbounded,
						...capped.reads,
						waiting:
							"waiting for the whole-suite slot as a commit gate, never refused at the wait bound (workflow-core#5274)",
					}
				: {
						...unbounded,
						gate: (/** @type {number} */ climbMb) =>
							(options.shortGate ?? memoryGate("the short gate"))(
								climbMb,
								shortMb,
							),
						part: true,
						waiting: `waiting as a short commit gate, a part-suite (workflow-core#5450): MemAvailable, less what running ${drawingPhrase("suite")} have yet to draw, under its ~${rungMb(shortMb)} MB rung, or the Windows-memory hold standing`,
					},
		refused: refusedRun,
		sayPlace,
		runShape: "whole",
		start: (_words, launch) =>
			spawnGate({
				...launch,
				holder,
				tree,
				waitMs: clock() - started,
				part: shortMb !== null,
				admission: capped.admission(),
			}),
	};
}

/**
 * @param {Options} options
 * @param {Out} err
 * @returns {import("./lib/gate-seat.js").GateRun[] | null}
 */
function readGateRuns(options, err) {
	const file = gateLogOf(options);
	const runs = readGateRunsAt(file);
	if (runs === null && file !== null)
		err.write(
			`${LABEL}: the gate-run record ${file} would not read; this gate waits for the whole-suite slot, charged its configured or default seat, and on the ladder its rung uncapped (workflow-core#5450, workflow-core#5591, workflow-core#6040).\n`,
		);
	return runs;
}

/**
 * @param {string} what
 * @returns {NonNullable<Options["shortGate"]>}
 */
const memoryGate = (what) => (climbMb, peakMb) => {
	const log = logger(LABEL);
	const { mb, windows } = readMemory(
		buildHostPorts(hostRoot(), log),
		log,
		what,
	);
	return memoryDenial(mb, climbMb, { windows, peakMb });
};

/**
 * @param {Options} options
 * @param {string[]} words
 * @returns {SlotWait}
 */
function buildBrowserWait(options, words) {
	const check = checkNameOf(words);
	const chargeMb =
		options.browserChargeMb ??
		launchChargeMb({ kind: "browser", check, root: hostRoot() });
	const queue = {
		...options,
		queueDir: options.queueDir ?? queueDirOf("browser"),
		slots: Number.POSITIVE_INFINITY, // ruling:R8575-1
	};
	const clock = options.monoClock ?? monotonicMs;
	const askedAt = clock();
	const gate = memoryGate("the browser check");
	return {
		queue,
		join: { ...queue, chargeMb },
		wait: waitOn({
			gate:
				options.gate ??
				((/** @type {number} */ climbMb) => gate(climbMb, chargeMb)),
			timeoutMs: Number.POSITIVE_INFINITY,
			waiting: `waiting for memory for ${check}: MemAvailable, less what running ${drawingPhrase("browser")} have yet to draw, under its ~${rungMb(chargeMb)} MB rung, or the Windows-memory hold standing (workflow-core#8575)`,
			traceLimbs: true,
		}),
		refused: refusedRun,
		sayPlace: sayNoPlace,
		start: (startWords, launch) =>
			samplingBrowser(handing(BROWSER_SLOT_ENV), options, {
				check,
				chargeMb,
				command: words.join(" "),
				waitS: Math.round((clock() - askedAt) / 1000),
			})(startWords, launch),
	};
}

/**
 * @param {Options} options
 * @returns {SlotWait}
 */
function buildLargeWait(options) {
	const capMb = options.largeCapMb;
	if (capMb === undefined) throw new Error("a large job's wait needs its cap");
	const queue = {
		...options,
		queueDir: options.queueDir ?? queueDirOf("large"),
	};
	const gate = memoryGate("the large job");
	return {
		queue,
		join: { ...queue, chargeMb: capMb },
		wait: waitOn({
			gate:
				options.gate ??
				((/** @type {number} */ climbMb) => gate(climbMb, capMb)),
			timeoutMs: Number.POSITIVE_INFINITY,
			waiting: `waiting to run a large job: another large job running, or MemAvailable, less what running ${drawingPhrase("large")} have yet to draw, under its ~${rungMb(capMb)} MB rung, or the Windows-memory hold standing (workflow-core#8747)`,
			cap: "one large job runs at a time (workflow-core#8747)",
			traceLimbs: true,
		}),
		refused: refusedRun,
		sayPlace: sayNoPlace,
		start: (words, launch) => startLarge(words, launch, capMb),
	};
}

/**
 * @param {string[]} words
 * @param {Launch} launch
 * @param {number} capMb
 */
function startLarge(words, launch, capMb) {
	let report = "";
	const child = spawnCommand(buildMeasuredArgv(words, capMb), {
		...launch,
		handed: LARGE_SLOT_ENV,
		peakFd: true,
		finish: (code) => {
			try {
				sayLargeEnd(launch.err, { code, capMb, report });
			} finally {
				launch.finish(code);
			}
		},
	});
	readReport(child, (t) => {
		report += t;
	});
	return child;
}

/**
 * @param {Out} err
 * @param {{ code: number, capMb: number, report: string }} ended
 */
function sayLargeEnd(err, { code, capMb, report }) {
	const peakMb = peakMbOf(report);
	err.write(
		`${LABEL}: the large job exited ${code}, ${peakMb === null ? "its memory peak unread" : `peak ${peakMb} MB`} under its ${capMb} MB cap.\n`,
	);
	if (oomKillsOf(report) > 0) {
		const what =
			code === 0
				? "the cap killed a process inside it, so its output may be incomplete"
				: "the cap killed it";
		err.write(
			`${LABEL}: ${what}: the job needs more than ${capMb} MB. Relaunch with a higher cap. ${NO_WORSE_METHOD}\n`,
		);
	}
}

/**
 * @param {string} text
 * @param {Options} options
 * @returns {{ capMb: number } | { why: string }}
 */
function checkCap(text, options) {
	const capMb = parseCapMb(text);
	if (capMb === null)
		return {
			why: `--large takes the job's memory cap as a whole number of MiB, not '${text}'.`,
		};
	const totalMb = readTotalMb();
	if (totalMb !== null && capMb > largestCapMb(totalMb))
		return {
			why: `this machine could never admit a ${capMb} MB cap, even with nothing else running: the largest it could is ${largestCapMb(totalMb)} MB. ${NO_WORSE_METHOD}`,
		};
	const { managerAnswersOnce } = require("./lib/user-scope.js");
	if (!(options.largeScope ?? managerAnswersOnce()))
		return {
			why: "no user scope answers here, so the job could not be capped.",
		};
	return { capMb };
}

/**
 * @param {Out} err
 * @returns {number}
 */
function readGateChargeMb(err) {
	try {
		const { readConfig } = require("./lib/workflow-core-config.js");
		return gateSeatChargeMb(readConfig({ root: hostRoot(), quiet: true }));
	} catch (e) {
		const fallback = gateSeatChargeMb(null);
		err.write(
			`${LABEL}: .claude/workflow-core.json would not read (${caught(e).message}); the gate seat is charged the default ${fallback} MB (workflow-core#5274).\n`,
		);
		return fallback;
	}
}

/**
 * @param {string | null} session
 * @returns {number | null}
 */
function readTicket(session) {
	if (!session) return null;
	try {
		const { readClaimedIssues } = require("./lib/arbiter-issue-claims.js");
		return readClaimedIssues(session)[0] ?? null;
	} catch {
		return null;
	}
}

/** @param {string[]} words */
const asGiven = (words) => words;

/** @param {Options} options */
const isRunInSuite = (options) =>
	(options.inSuite ?? (() => isInSuite(options)))();

/**
 * @satisfies {Record<string, {
 *   refusal: (words: string[]) => string | null,
 *   heldMarkerEnv: string,
 *   runsAtOnceInSuite: (options: Options) => boolean,
 *   logsWait: boolean,
 *   wait: (options: Options, words: string[]) => SlotWait,
 *   argv: (words: string[]) => string[],
 *   flag?: "boolean" | "value",
 * }>}
 */
const SLOT_KINDS = {
	seat: {
		refusal: suiteRefusedWith(SEAT_REFUSAL),
		heldMarkerEnv: GATE_ENV,
		runsAtOnceInSuite: () => false,
		logsWait: true,
		wait: buildSeatWait,
		flag: /** @type {const} */ ("boolean"),
		argv: asGiven,
	},
	tsc: {
		refusal: suiteRefusedWith(TSC_REFUSAL),
		heldMarkerEnv: TSC_SLOT_ENV,
		runsAtOnceInSuite: () => false,
		logsWait: true,
		wait: buildTscWait,
		flag: /** @type {const} */ ("boolean"),
		argv: asGiven,
	},
	browser: {
		refusal: suiteRefusedWith(BROWSER_REFUSAL),
		heldMarkerEnv: BROWSER_SLOT_ENV,
		runsAtOnceInSuite: isRunInSuite,
		logsWait: false,
		wait: buildBrowserWait,
		flag: /** @type {const} */ ("boolean"),
		argv: asGiven,
	},
	large: {
		refusal: suiteRefusedWith(LARGE_REFUSAL),
		heldMarkerEnv: LARGE_SLOT_ENV,
		runsAtOnceInSuite: isRunInSuite,
		logsWait: true,
		wait: buildLargeWait,
		flag: /** @type {const} */ ("value"),
		argv: asGiven,
	},
	gate: {
		refusal: () => null,
		heldMarkerEnv: GATE_ENV,
		runsAtOnceInSuite: isRunInSuite,
		logsWait: true,
		wait: buildGateWait,
		flag: /** @type {const} */ ("boolean"),
		argv: (words) => ["sh", "-c", words.join(" ")],
	},
	other: {
		refusal: plainRefusal,
		heldMarkerEnv: GATE_ENV,
		runsAtOnceInSuite: () => false,
		logsWait: true,
		wait: buildOtherWait,
		argv: asGiven,
	},
};

const GIT_SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

const SLOT_FLAGS = /** @type {Exclude<Slot, "other">[]} */ (
	Object.keys(SLOT_KINDS).filter((slot) => slot !== "other")
);

const SLOT_FLAG_SPEC = Object.fromEntries(
	SLOT_FLAGS.map((slot) => [`--${slot}`, SLOT_KINDS[slot].flag]),
);

/**
 * @param {Record<string, unknown>} flags
 * @returns {Slot | undefined}
 */
function slotOf(flags) {
	const slots = SLOT_FLAGS.filter((slot) => Boolean(flags[`--${slot}`]));
	if (slots.length > 1) return;
	return slots[0] ?? "other";
}

/**
 * @param {string[]} argv
 * @param {Options} [options]
 * @returns {Promise<number>}
 */
async function main(argv, options = {}) {
	const parsed = parseOrCode(argv, {
		usage: USAGE,
		flags: { ...SLOT_FLAG_SPEC, "--tree": "value" },
		min: 1,
		max: Number.POSITIVE_INFINITY,
	});
	if (typeof parsed === "number") return parsed;
	const words = parsed.positionals;
	const slot = slotOf(parsed.flags);
	const err = options.err ?? STDERR;
	if (slot === undefined) {
		err.write(
			`${LABEL}: ${SLOT_FLAGS.map((f) => `--${f}`).join(", ")} hold different slots; give one.\n`,
		);
		return 2;
	}
	const tree = parsed.flags["--tree"];
	if ((slot === "gate") !== (typeof tree === "string")) {
		err.write(
			`${LABEL}: --gate and --tree go together: a gate run is recorded against the sha of the tree it tests (workflow-core#5448).\n`,
		);
		return 2;
	}
	if (typeof tree === "string" && !GIT_SHA.test(tree)) {
		err.write(`${LABEL}: --tree takes a git tree's sha, not '${tree}'.\n`);
		return 2;
	}
	const large = parsed.flags["--large"];
	const cap = typeof large === "string" ? checkCap(large, options) : null;
	const why = cap && "why" in cap ? cap.why : SLOT_KINDS[slot].refusal(words);
	if (why) {
		err.write(`${LABEL}: not queued — ${why}\n`);
		return 2;
	}
	return run(
		words,
		slot,
		{
			...options,
			...(typeof tree === "string" ? { tree } : {}),
			...(cap && "capMb" in cap ? { largeCapMb: cap.capMb } : {}),
		},
		err,
	);
}

/** @param {Options} options */
const queueLogOf = (options) =>
	options.queueLog === undefined
		? queueExitLogPath(hostRoot())
		: options.queueLog;

/**
 * @param {string[]} words
 * @param {Slot} slot
 * @param {Options} options
 * @param {Out} err
 * @returns {Promise<number>}
 */
async function run(words, slot, options, err) {
	const session = sessionOf(options);
	const kind = SLOT_KINDS[slot];
	const logExit = queueExitLogger({
		file: kind.logsWait ? queueLogOf(options) : null,
		kind: slot,
		session,
		label: LABEL,
		err,
	});

	const held = heldMarker(kind.heldMarkerEnv, options) !== null;
	const pin =
		slot === "other" && !held ? pinLaunch(words, session, options, err) : null;
	const unseated = held || kind.runsAtOnceInSuite(options);
	const slotted = kind.wait(options, words);
	const { queue, join, wait, refused, exitExtra, joining } = slotted;
	const logged = withExitExtra(logExit, exitExtra);
	const signals = signalsOf(options);
	/** @type {QueueChild | null} */
	let child = null;
	const seatAfter = (/** @type {number} */ waitedMs) => {
		const made = queueSeat({
			queue,
			join: unseated ? false : { ...join, session },
			waitedMs,
			logExit: logged,
			signals: {
				...signals,
				onSignal: (signal) => made === seat && passOn(child, signal),
			},
		});
		return made;
	};
	let seat = seatAfter(0);
	if (joining && !unseated) {
		const joined = await joinOrSeat(
			{ ...joining, logExit: logged, signals },
			seat,
			seatAfter,
		);
		if ("code" in joined) return joined.code;
		seat = joined.seat;
	}
	/** @type {(code: number) => void} */
	let finish = noop;
	const done = new Promise((resolve) => {
		finish = (code) => {
			seat.leave();
			resolve(code);
		};
	});

	if (!unseated) slotted.sayPlace();
	const outcome = unseated
		? null
		: await seat.wait({
				label: LABEL,
				...queue,
				...wait(seat.stamps),
			});
	const started =
		outcome === "refused"
			? null
			: startRun(slotted, {
					words,
					launched: kind.argv(words),
					session,
					unseated,
					held,
					pin,
					launch: { seat, options, err, finish },
				});
	child = started?.child ?? null;
	if (started === null) finish(refused(err));
	const status = await done;
	started?.teardown();
	pin?.drop();
	const again = slotted.retry?.() ?? null;
	if (again === null) return status;
	err.write(`${LABEL}: ${again.why}.\n`);
	return run(words, slot, again.options, err);
}

/**
 * @param {SlotWait} slotted
 * @param {{ words: string[], launched: string[], session: string | null,
 *   unseated: boolean, held: boolean, pin: Pin | null,
 *   launch: Omit<Launch, "row" | "place"> }} run
 * @returns {{ child: QueueChild, teardown: () => void }}
 */
function startRun(
	slotted,
	{ words, launched, session, unseated, held, pin, launch: seated },
) {
	const { options, err } = seated;
	const pinned = pin === null ? null : openPin(pin, words, options, err);
	const teardown = pinned?.teardown ?? noop;
	try {
		if (pinned) fs.mkdirSync(pinned.place.cwd, { recursive: true });
		const row = openRow(slotted, {
			words,
			launched,
			options,
			err,
			session,
			unseated,
			tree: pinned?.dir ?? null,
		});
		const launch = {
			...seated,
			row,
			...(pinned === null ? {} : { place: pinned.place }),
		};
		const child = held
			? spawnCommand(launched, { handed: null, ...launch })
			: slotted.start(pinned?.words ?? words, launch);
		return { child, teardown };
	} catch (error) {
		teardown();
		throw error;
	}
}

/**
 * workflow-core#8402
 * @param {string[]} words
 * @param {string | null} session
 * @param {Options} options
 * @param {Out} err
 * @returns {Pin | null}
 */
function pinLaunch(words, session, options, err) {
	if (session === null) return null;
	const cwd = deref(options.worktree?.cwd ?? process.cwd());
	const pathVars = readPathVars(process.env).map(([, value]) => value);
	const { root, error } = readSnapshotRoot([...words, ...pathVars], cwd);
	if (error !== null) err.write(fallbackLine(LABEL, error));
	if (root === null) return null;
	const tree = buildSnapshot(root, snapshotOptions(options, err));
	if (tree.error === null) {
		const drop = recordLaunch(session, words, options, err);
		return { root, cwd, tree, drop };
	}
	err.write(fallbackLine(LABEL, tree.error));
	return null;
}

/**
 * @param {string} session
 * @param {string[]} words
 * @param {Options} options
 * @param {Out} err
 */
const recordLaunch = (session, words, { queueDir }, err) =>
	recordRun({
		session,
		args: words,
		runner: LABEL,
		...(queueDir === undefined ? {} : { queueDir }),
		warn: (text) => err.write(text),
	});

/**
 * @param {Pin} pin
 * @param {string[]} words
 * @param {Options} options
 * @param {Out} err
 * @returns {Pinned | null}
 */
function openPin({ root, cwd, tree }, words, options, err) {
	const made = openPinned(root, tree, snapshotOptions(options, err));
	if (made.error !== null) {
		err.write(fallbackLine(LABEL, made.error));
		return null;
	}
	const { dir, teardown } = made;
	const at = inSnapshot(cwd, root, dir);
	announceSnapshot(LABEL, tree, { root, dir, out: err, err });
	/** @param {string} word */
	const moved = (word) =>
		mapPathTokens(word, (token) => inSnapshot(token, root, dir));
	return {
		dir,
		place: {
			cwd: at,
			env: {
				...scrubbedGitEnv(process.env),
				...Object.fromEntries(
					readPathVars(process.env).map(([name, value]) => [
						name,
						moved(value),
					]),
				),
				...launchRootEnv(root),
				PWD: at,
			},
		},
		words: words.map(moved),
		teardown,
	};
}

/**
 * @param {Options} options
 * @param {Out} err
 */
const snapshotOptions = ({ sessionId, snapshotOwner }, err) => ({
	err,
	...(sessionId ? { sessionId } : {}),
	...(snapshotOwner === undefined ? {} : { snapshotOwner }),
});

/**
 * @param {SlotWait} slotted
 * @param {{ words: string[], launched: string[], options: Options, err: Out,
 *   session: string | null, unseated: boolean, tree: string | null }} run
 */
function openRow(
	{ runShape, join },
	{ words, launched, options, err, session, unseated, tree },
) {
	const { ledgerRoot = hostRoot() } = options;
	if (runShape === undefined || ledgerRoot === null) return null;
	const { unwrapped, suiteWords } = buildRunReader(options, launched);
	return openRunRow({
		argv: words,
		ran: unwrapped.map(({ words: inner }) => suiteWords(inner)),
		shape: runShape,
		wholeSlot: !unseated && (join || undefined)?.weight?.wholeSlot !== false,
		session,
		tree: tree ?? options.worktree?.toplevel ?? worktreeRoot(),
		root: ledgerRoot,
		wall: options.clock ?? Date.now,
		mono: options.monoClock ?? monotonicMs,
		say: (text) => err.write(`${LABEL}: ${text}.\n`),
	});
}

/** @param {Options} options */
const signalsOf = (options) => ({
	...(options.signals ? { emitter: options.signals } : {}),
	...(options.exit ? { exit: options.exit } : {}),
});

/**
 * @param {QueueChild | null} child
 * @param {NodeJS.Signals} signal
 * @returns {boolean}
 */
function passOn(child, signal) {
	if (!child) return false;
	if (child.passSignal) child.passSignal(signal);
	else child.kill(signal);
	return true;
}

/**
 * @param {ReturnType<typeof queueExitLogger>} logExit
 * @param {SlotWait["exitExtra"]} exitExtra
 * @returns {ReturnType<typeof queueExitLogger>}
 */
function withExitExtra(logExit, exitExtra) {
	if (!exitExtra) return logExit;
	return (reason, waitMs, extra) =>
		logExit(reason, waitMs, { ...extra, ...exitExtra });
}

/**
 * @param {Options} options
 * @param {Out} err
 * @param {{ repo: string | null, session: string | null, command: string }} holder
 * @param {Omit<import("./lib/gate-seat.js").GateRun, "at" | "repo" | "command" | "session" | "ticket">} measured
 */
function recordGateRun(options, err, holder, measured) {
	const file = gateLogOf(options);
	const landed = appendGateRun(file, {
		at: new Date().toISOString(),
		repo: holder.repo,
		command: holder.command,
		session: holder.session,
		ticket:
			options.ticket === undefined
				? readTicket(holder.session)
				: options.ticket,
		...measured,
	});
	if (!landed && file)
		err.write(
			`${LABEL}: this gate run was not recorded on ${file}, so the gate-run count will miss it.\n`,
		);
}

/**
 * @param {Options} options
 * @param {string | null} session
 */
function sayBudget(options, session) {
	const out = options.stdout ?? STDOUT;
	/** @param {string} line */
	const say = (line) => out.write(`${LABEL}: ${line}\n`);
	try {
		const read =
			options.budgetNotice ??
			require("./lib/budget-notice.mts").readBudgetNotice;
		const notice = read(session, say);
		if (notice !== null) say(notice);
	} catch (error) {
		say(
			`whether the refill loop limits this session's failed gate runs would not read (${caught(error).message}).`,
		);
	}
}

/**
 * @param {{
 *   seat: ReturnType<typeof queueSeat>,
 *   options: Options,
 *   err: Out,
 *   finish: (code: number) => void,
 *   holder: { repo: string | null, session: string | null, command: string },
 *   tree: string,
 *   waitMs: number,
 *   part: boolean,
 *   admission: import("./lib/part-suite-peak.js").PartAdmission | undefined,
 *   row?: Launch["row"],
 * }} launch
 */
function spawnGate({
	seat,
	options,
	err,
	finish,
	holder,
	tree,
	waitMs,
	part,
	admission,
	row,
}) {
	const { command } = holder;
	const selection = makeGateSelectionFile(err);
	const clock = options.monoClock ?? monotonicMs;
	const {
		readProcessChildren,
		readTreeSample,
		sampleTreePeak,
		TREE_PEAK_SAMPLE_MS,
	} = require("./lib/admission.js");
	const sampleMs = options.sampleMs ?? TREE_PEAK_SAMPLE_MS;
	/** @type {ReturnType<typeof startGatePids> | undefined} */
	let pids;
	const samples = buildTreeReads(options.treeSample ?? readTreeSample, (seen) =>
		pids?.see(seen),
	);
	const running = (options.spawnFn ?? spawnQueued)("sh", ["-c", command], {
		stdio: ["inherit", "inherit", 1],
		detached: true,
		env: {
			...withMergeParents(process.cwd(), process.env),
			[GATE_ENV]: seat.ticket,
			...selection.env,
			...row?.env,
		},
	});
	const spawnedAt = clock();
	const spawnedWallAt = Date.now();
	/** @type {ReturnType<typeof sampleTreePeak> | undefined} */
	let sampler;
	/** @type {import("./lib/run-memory.js").Sampler | null} */
	let capRecord = null;
	/** @type {import("./lib/gate-seat.js").GateOutcome | null} */
	let forced = null;
	/** @type {Promise<void> | null} */
	let ending = null;
	let isClosed = false;
	const ceiling = ceilingMs();
	const held = armCeiling({
		pgid: running.pid,
		ms: ceiling,
		...(options.schedule ? { schedule: options.schedule } : {}),
		onCeiling: () => {
			forced = "ceiling";
			err.write(
				`${LABEL}: ${ceilingHeadline(`'${holder.command}'`, { elapsed: clock() - spawnedAt, ceiling })}. ${CEILING_CLOSE.join(" ")}\n`,
			);
			if (!running.pid) return;
			const children = readProcessChildren(); // ruling:R8395-1
			for (const failure of killTree("the gate", running.pid, children)) // ruling:R8395-1
				err.write(`${LABEL}: ${failure}`);
			const missed = seat.ticket
				? killCarrying(GATE_ENV, seat.ticket, {})
				: null;
			if (missed) err.write(`${LABEL}: ${carrierUnkilled(missed, "the gate")}`);
		},
	});
	if (held.error)
		err.write(`${LABEL}: suite deadline not written (${held.error})\n`);
	running.once("spawn", () => {
		row?.spawned();
		seat.spawned();
		pids = startGatePids(holder, {
			sampleMs,
			...(options.gatePidsDir ? { dir: options.gatePidsDir } : {}),
		});
		sampler = sampleTreePeak(running.pid, {
			treePss: samples.treePss,
			ms: sampleMs,
		});
		if (isCapped(admission)) {
			capRecord = openCapRecord(
				["sh", "-c", command],
				{ options, err },
				admission,
				"whole",
			);
			capRecord?.setMain(running.pid ?? null);
		}
	});
	/** @param {number} code @param {import("./lib/gate-seat.js").GateOutcome} outcome */
	const close = (code, outcome) => {
		isClosed = true;
		const { peakKb } = sampler?.stop() ?? { peakKb: 0 };
		try {
			capRecord?.stop();
		} catch (error) {
			err.write(
				`${LABEL}: the capped gate's memory record would not close (${caught(error).message}) (workflow-core#5812).\n`,
			);
		}
		const unrecorded = pids?.stop() ?? null;
		if (unrecorded)
			err.write(
				`${LABEL}: this gate run's pids were not recorded (${unrecorded}), so a memory kill under it will not be named its (workflow-core#5269).\n`,
			);
		if (samples.unreadCount() > 0)
			err.write(
				`${LABEL}: ${samples.unreadCount()} of this gate run's tree samples would not read (${samples.firstUnread()}), so its recorded peakTreeMb is a floor; set no gateSeatMb from it.\n`,
			);
		held.release();
		const chose = selection.take();
		recordGateRun(options, err, holder, {
			tree,
			waitS: Math.round(waitMs / 1000),
			runS: Math.round((clock() - spawnedAt) / 1000),
			wallS: Math.round((Date.now() - spawnedWallAt) / 1000),
			outcome,
			peakTreeMb: Math.round(peakKb / 1024),
			...(part ? { part: true } : {}),
			...(chose === null ? {} : { selection: chose }),
		});
		if (outcome === "red" || outcome === "ceiling")
			sayBudget(options, holder.session);
		finish(code);
		row?.close(code, { ceiling: outcome === "ceiling" });
	};
	running.once("error", (error) => {
		err.write(`${LABEL}: ${command} would not start — ${error.message}\n`);
		close(127, "red");
	});
	running.once("exit", (code, signal) => {
		if (forced === "ceiling") return close(1, "ceiling");
		const status = exitStatus(code, signal);
		const outcome = signal ? "killed" : gateOutcome(status);
		if (!ending) return close(status, outcome);
		ending.then(() => close(status, outcome));
	});
	return Object.assign(running, {
		/** @param {NodeJS.Signals} signal */
		passSignal: (signal) => {
			row?.stopped();
			const { pid } = running;
			if (!pid || isClosed) running.kill(signal);
			else if (ending) killGroup(pid, signal);
			else
				ending = endSignalledGate({
					pgid: pid,
					ticket: seat.ticket,
					signal,
					say: (text) => err.write(`${LABEL}: ${text}`),
					graceMs: options.signalGraceMs,
				});
		},
	});
}

/**
 * @param {number} status
 * @returns {import("./lib/gate-seat.js").GateOutcome}
 */
function gateOutcome(status) {
	if (status === 0) return "pass";
	return status === SUITE_NOT_RUN_EXIT ? "not-run" : "red";
}

/**
 * @param {Out} err
 * @returns {{ env: Record<string, string>, take: () => string | null }}
 */
function makeGateSelectionFile(err) {
	return makeHandedFile({
		envName: GATE_SELECTION_ENV,
		name: "gate-selection",
		read: readGateSelection,
		unmade: "this gate run's record will carry no selection",
		say: (text) => err.write(`${LABEL}: ${text}.\n`),
	});
}

/**
 * @param {string[]} words
 * @param {{
 *   handed: string | null | undefined,
 *   seat: ReturnType<typeof queueSeat>,
 *   options: Options,
 *   err: Out,
 *   finish: (code: number) => void,
 *   capture?: ReturnType<typeof captureRun>,
 *   peakFd?: boolean,
 *   settles?: () => boolean,
 *   row?: Launch["row"],
 *   place?: Launch["place"],
 * }} launch
 */
function spawnCommand(
	words,
	{ handed, seat, options, err, finish, capture, peakFd, settles, row, place },
) {
	const [command = "", ...args] = words;
	/** @type {import("node:child_process").IOType} */
	const out = capture ? "pipe" : "inherit";
	/** @type {import("node:child_process").IOType[]} */
	const stdio = [
		"inherit",
		out,
		out,
		...(peakFd ? /** @type {const} */ (["pipe"]) : []),
	];
	const running = (options.spawnFn ?? spawnQueued)(command, args, {
		stdio,
		...(place === undefined ? {} : { cwd: place.cwd }),
		...(handed || row || place
			? {
					env: {
						...(place?.env ?? process.env),
						...(handed ? { [handed]: seat.ticket } : {}),
						...row?.env,
					},
				}
			: {}),
	});
	const wall = options.clock ?? Date.now;
	/** @type {number | null} */
	let spawnedAt = null;
	running.once("spawn", () => {
		spawnedAt = wall();
		row?.spawned();
		seat.spawned();
	});
	if (capture) {
		tee(running.stdout, [options.stdout ?? STDOUT, { write: capture.out }]);
		tee(running.stderr, [err, { write: capture.err }]);
	}
	let ended = false;
	/** @param {number} code */
	const end = (code) => {
		if (ended) return;
		ended = true;
		finish(code);
		capture?.release();
		row?.close(code);
	};
	running.once("error", (error) => {
		err.write(`${LABEL}: ${command} would not start — ${error.message}\n`);
		capture?.close();
		end(127);
	});
	running.once(capture || peakFd ? "close" : "exit", (code, signal) => {
		if (spawnedAt !== null && (settles?.() ?? true))
			capture?.settle({ code, signal, spawnedAt, endedAt: wall() });
		else capture?.close();
		end(exitStatus(code, signal));
	});
	if (row)
		return Object.assign(running, {
			/** @param {NodeJS.Signals} signal */
			passSignal: (signal) => {
				row.stopped();
				running.kill(signal);
			},
		});
	return running;
}

/**
 * @param {ChildStream | null} stream
 * @param {Out[]} sinks
 */
function tee(stream, sinks) {
	if (!stream) return;
	stream.setEncoding("utf8");
	stream.on("data", (/** @type {string} */ text) => {
		for (const sink of sinks) sink.write(text);
	});
}

if (require.main === module) {
	Object.assign(process.env, originEnv());
	main(process.argv.slice(2))
		.then((code) => {
			process.exitCode = code;
		})
		.catch((/** @type {unknown} */ error) => {
			process.stderr.write(`${LABEL} crashed: ${error}\n`);
			process.exitCode = 1;
		});
}

module.exports = { main };
