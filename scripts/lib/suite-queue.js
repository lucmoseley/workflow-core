const { AsyncLocalStorage } = require("node:async_hooks");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { writeFileAtomic } = require("./atomic-write.js");
const { caught, ignoreFailure } = require("./caught.js");
const {
	asObject,
	isStringOrNull,
	isOptionalNumber,
} = require("./json-shape.mts");
const { partKindOf } = require("./part-suite-peak.js");
const { monotonicMs } = require("./clock.js");
const { GATE_ROLE, GATE_SEAT_DEFAULT_MB } = require("./gate-seat.js");
const {
	WHOLE_SUITE_MAX,
	isNextRunnerLine,
	isVitestRunnerLine,
	readCarriedWeightOf,
	readPs,
} = require("./suite-ladder.js");
const { pidAlive } = require("./arbiter-proc.js");
const { NODE_OPTIONS_PATTERN } = require("./node-options-pattern.js");
const { escapeRe } = require("./regex-group.mts");
const {
	FIELD,
	readAncestorsOf,
	readParentOf,
	readStatFields,
} = require("./proc-stat.js");
const { VITEST_WRAPPER } = require("./launch-spellings.mts");
const { shellQuote } = require("./sh-quote.mts");
const {
	TEST_PY_WORKERS,
	isOtherRunner,
	suiteLaunchKind,
	NO_HOST_PORTS,
} = require("./suite-launch.js");
const { vitestLineSize, weighCarried } = require("./suite-bounded.js");
const { hostRoot } = require("./host-root.js");
const { chargeMb: launchChargeMb } = require("./launch-charge.js");
const {
	TSC_QUEUE_NAME,
	defaultTscQueueDir,
	isTscRunner,
	runnerPeakMb,
} = require("./tsc-slot.js");
const {
	BROWSER_QUEUE_NAME,
	defaultBrowserQueueDir,
} = require("./browser-slot.mts");
const {
	LARGE_QUEUE_NAME,
	defaultLargeQueueDir,
} = require("./large-slot.mts");
const { sweepJoinFiles } = require("./tsc-join-files.js");
const { isLanderRun } = require("./session-id.js");
const {
	HOLD_STAMPS,
	SESSION_PLACES,
	buildHoldListeners,
	waitForGate,
} = require("./gate-wait.js");

/**
 * @typedef {{ readdirSync: (dir: string) => string[], readFileSync: (file: string, encoding: "utf8") => string }} MarkerFs
 */
/** @typedef {{ queueFs?: typeof fs, alive?: (pid: number) => boolean, treePssKb?: (pid: number) => number, onUnread?: (dir: string, error: unknown) => void, ps?: typeof readPs, parentOf?: (pid: number) => number, carriedOf?: typeof readCarriedWeightOf, rungQueue?: string | null, uncharged?: (row: { pid: number, args: string }) => boolean, self?: number, directQueue?: string | null }} ClimbOptions */
/** @typedef {"all" | "off-rung"} ClimbScope */
/**
 * @typedef {{ pid: number, queue: string | null, session?: string, command?: string }} LaunchName
 * @typedef {LaunchName & { climbMb: number }} ClimbLaunch
 * @typedef {(climbMb: number, launches: ClimbLaunch[]) => void} ClimbListener
 */
/**
 * @typedef {import("./gate-wait.js").GateDenial} GateDenial
 * @typedef {import("./gate-wait.js").TurnHold} TurnHold
 * @typedef {import("./gate-wait.js").SessionPlace} SessionPlace
 * @typedef {import("./gate-wait.js").SessionCapHold} SessionCapHold
 * @typedef {import("./gate-wait.js").WaitExitReason} WaitExitReason
 * @typedef {import("./gate-wait.js").WaitOutcome} WaitOutcome
 * @typedef {import("./gate-wait.js").WaitHold} WaitHold
 * @typedef {import("./gate-wait.js").HoldStamp} HoldStamp
 * @typedef {import("./gate-wait.js").HoldListeners} HoldListeners
 * @typedef {import("./gate-wait.js").Admission} Admission
 */
const OTHER_STAMPS = /** @type {const} */ (["admitted", "yielding"]);
/** @typedef {(typeof OTHER_STAMPS)[number] | HoldStamp} MarkerStamp */
/** @type {readonly MarkerStamp[]} */
const MARKER_STAMPS = [
	...OTHER_STAMPS,
	.../** @type {HoldStamp[]} */ (Object.keys(HOLD_STAMPS)),
];
/**
 * @typedef {{ repo: string | null, session: string | null, command: string }} SeatHolder
 * @typedef {import("./tsc-join-files.js").TscHolder} TscHolder
 * @typedef {import("./part-suite-peak.js").PartKind} PartKind
 * @typedef {{ chargeMb?: number, weight?: import("./suite-handoff.js").CarriedWeight }} SpawnCharge
 * @typedef {{ pid: number, at: number, start?: number, role?: string, chargeMb?: number, memoryRungMb?: number, part?: boolean, kind?: PartKind, files?: number, spawned?: boolean, enteredAt?: number, session?: string | null } & { [K in MarkerStamp]?: boolean }} QueueRecord
 */
/**
 * @typedef {Omit<Parameters<typeof waitForGate>[0], "admit" | "gate"> & { gate?: Parameters<typeof waitForGate>[0]["gate"], gateRead?: Parameters<typeof gateDenies>[1], gateWords?: string[] | null, gateWeight?: import("./suite-handoff.js").CarriedWeight | null, gateCapMb?: number }} SeatWaitOptions
 * @typedef {Omit<SeatWaitOptions, "onExit"> & Parameters<typeof queueJoin>[0] & Parameters<typeof readTurn>[0]} QueuedLaunchOptions
 */

/** @type {Record<string, (v: unknown) => boolean>} */
const QUEUE_RECORD_FIELDS = {
	start: (v) => typeof v === "number",
	role: (v) => typeof v === "string",
	chargeMb: (v) => typeof v === "number",
	memoryRungMb: (v) => typeof v === "number",
	part: (v) => typeof v === "boolean",
	kind: (v) => partKindOf(v) !== null,
	files: (v) => typeof v === "number",
	spawned: (v) => typeof v === "boolean",
	enteredAt: (v) => typeof v === "number",
	session: isStringOrNull,
	...Object.fromEntries(
		MARKER_STAMPS.map((stamp) => [
			stamp,
			(/** @type {unknown} */ v) => typeof v === "boolean",
		]),
	),
};

/** @param {unknown} value @returns {value is QueueRecord} */
const isQueueRecord = (value) => {
	const record = asObject(value);
	return (
		typeof record?.pid === "number" &&
		typeof record.at === "number" &&
		Object.entries(QUEUE_RECORD_FIELDS).every(
			([field, holds]) => record[field] === undefined || holds(record[field]),
		)
	);
};

const QUEUE_PREFIX = "wfc-suite-queue-";
const QUEUE_NAME = "wfc-suite-queue";

/** @returns {string} */
function defaultQueueDir() {
	return path.join(os.tmpdir(), QUEUE_NAME);
}

const DIRECT_NAME = "wfc-suite-direct";

/** @param {string} queueDir */
const directDirOf = (queueDir) =>
	path.join(path.dirname(queueDir), DIRECT_NAME);

/** @type {Record<string, () => number>} */
const PEAK_MB = {
	[QUEUE_NAME]: () => launchChargeMb({ kind: "suite" }),
	[TSC_QUEUE_NAME]: () => launchChargeMb({ kind: "tsc", root: hostRoot() }),
	[BROWSER_QUEUE_NAME]: () => launchChargeMb({ kind: "browser" }),
	[LARGE_QUEUE_NAME]: () =>
		require("./session-scope.js").MEMORY_MAX_BYTES / 1024 ** 2,
};
const ADMITTING_QUEUES = Object.keys(PEAK_MB);

/**
 * @param {string} name
 * @param {Pick<QueueRecord, "part" | "files" | "chargeMb">} record
 * @returns {number}
 */
function peakMbOf(name, record) {
	if (Number.isFinite(record.chargeMb)) return Number(record.chargeMb);
	const { part, files } = record;
	if (name !== QUEUE_NAME || part !== true || files === undefined)
		return PEAK_MB[name]?.() ?? 0;
	const { workers } = weighCarried({ resolvedFiles: files, wholeSlot: false });
	return launchChargeMb({ kind: "part", files, workers });
}

/**
 * @param {string} queueDir
 * @returns {string[]}
 */
function peerQueueDirs(queueDir) {
	const name = path.basename(queueDir);
	if (!ADMITTING_QUEUES.includes(name)) return [];
	return ADMITTING_QUEUES.filter((n) => n !== name).map((n) =>
		path.join(path.dirname(queueDir), n),
	);
}

/**
 * @param {string} queueDir
 * @returns {string[]}
 */
const climbQueueDirs = (queueDir) =>
	path.basename(queueDir) === BROWSER_QUEUE_NAME
		? [...peerQueueDirs(queueDir), queueDir]
		: peerQueueDirs(queueDir);

/** @param {QueueRecord} record */
function isUnspawnedAdmission(record) {
	return record.admitted === true && record.spawned !== true;
}

/**
 * @param {string} queueDir
 * @param {(record: QueueRecord) => boolean} keep
 * @param {{ queueFs?: typeof fs, alive?: (pid: number) => boolean }} options
 * @returns {(QueueRecord & { queue: string })[]}
 */
function readPeerMarkers(queueDir, keep, { queueFs = fs, alive = pidAlive }) {
	return peerQueueDirs(queueDir).flatMap((dir) => {
		const live = readMarkers(dir, queueFs)
			.markers.map((m) => m.record)
			.filter((r) => !isMarkerStale(r, { alive }));
		const capped = sessionCapped(live);
		return live
			.filter((r) => keep(r) && !capped.has(r.pid))
			.map((r) => ({ ...r, queue: path.basename(dir) }));
	});
}

/**
 * @param {QueueRecord[]} records
 * @param {string} queueDir
 * @param {{ pid: number, queueFs: typeof fs, alive: (pid: number) => boolean }} options
 * @returns {(QueueRecord & { queue: string })[]}
 */
function openAdmissions(records, queueDir, { pid, queueFs, alive }) {
	const queue = path.basename(queueDir);
	return records
		.filter(
			(r) =>
				r.pid !== pid &&
				isUnspawnedAdmission(r) &&
				!isMarkerStale(r, { alive }),
		)
		.map((r) => ({ ...r, queue }))
		.concat(
			readPeerMarkers(queueDir, isUnspawnedAdmission, { queueFs, alive }),
		);
}

/**
 * @param {string} queueDir
 * @param {Pick<QueueRecord, "pid" | "at">} mine
 * @param {{ queueFs?: typeof fs, alive?: (pid: number) => boolean }} options
 * @returns {{ pid: number, queue: string }[]}
 */
function readPeerClimbHeld(queueDir, mine, options) {
	return readPeerMarkers(
		queueDir,
		(r) =>
			r.climbHeld === true &&
			r.admitted !== true &&
			r.spawned !== true &&
			joinedBefore(r, mine),
		options,
	).map(({ pid, queue }) => ({ pid, queue }));
}

/** @type {AsyncLocalStorage<ClimbListener>} */
const climbReads = new AsyncLocalStorage();

/**
 * @param {string[]} queueDirs
 * @param {ClimbOptions} [options]
 * @returns {number}
 */
function readClimbMb(
	queueDirs,
	{
		queueFs = fs,
		alive = pidAlive,
		treePssKb = (pid) => require("./admission.js").readTreePssKb(pid),
		onUnread = logClimbUnread,
		ps = readPs,
		parentOf = readParentOf,
		carriedOf = readCarriedWeightOf,
		rungQueue = null,
		uncharged = () => false,
		self = process.pid,
		directQueue = queueDirs.find((d) => path.basename(d) === QUEUE_NAME) ??
			null,
	} = {},
) {
	const { runners, unmarked } = readUnmarkedRunners(queueDirs, {
		queueFs,
		alive,
		onUnread,
		ps,
		parentOf,
		directQueue,
	});
	const onRung = readRungPids(runners, rungQueue, parentOf);
	/** @param {string} dir */
	const readLive = (dir) => {
		const { markers, error } = readMarkers(dir, queueFs);
		if (error) onUnread(dir, error);
		return markers
			.map((m) => m.record)
			.filter((r) => !isMarkerStale(r, { alive }));
	};
	/** @type {Map<string, QueueRecord[]>} */
	const liveIn = new Map();
	const charges = queueDirs.flatMap((dir) => {
		const name = path.basename(dir);
		const live = readLive(dir);
		liveIn.set(dir, live);
		const offRung = (/** @type {number} */ pid) =>
			!(name === rungQueue && onRung.has(pid));
		return live
			.filter(
				(r) => r.spawned === true && r.yielding !== true && offRung(r.pid),
			)
			.map((r) => ({ ...launchNameOf(r, dir), peakMb: peakMbOf(name, r) }));
	});
	const direct =
		directQueue === null
			? []
			: readDirectCharges(directQueue, {
					queueFs,
					alive,
					onUnread,
					parentOf,
					self,
					onRung,
					held: new Set(
						(liveIn.get(directQueue) ?? readLive(directQueue)).map(
							(r) => r.pid,
						),
					),
				});
	const names = queueDirs.map((dir) => path.basename(dir));
	const bare = unmarked.flatMap((row) => {
		if (uncharged(row)) return [];
		const runner = runnerOf(row.args);
		const charged =
			runner !== undefined &&
			(runner.queue === null ||
				(runner.queue !== rungQueue && names.includes(runner.queue)));
		return charged
			? [
					{
						pid: row.pid,
						queue: null,
						command: row.args,
						peakMb: runner.peakMbOf(row, carriedOf),
					},
				]
			: [];
	});
	const launches = [...charges, ...direct, ...bare].flatMap(
		({ peakMb, ...name }) => {
			const climbMb = peakMb - Math.floor(treePssKb(name.pid) / 1024);
			return climbMb > 0 ? [{ ...name, climbMb }] : [];
		},
	);
	const sumMb = launches.reduce((mb, { climbMb }) => mb + climbMb, 0);
	climbReads.getStore()?.(sumMb, launches);
	return sumMb;
}

/**
 * @param {QueueRecord} record
 * @param {string} dir
 * @returns {LaunchName}
 */
const launchNameOf = ({ pid, session }, dir) => ({
	pid,
	queue: path.basename(dir),
	...(session ? { session } : {}),
});

/**
 * @param {string} suiteDir
 * @param {Required<Pick<ClimbOptions, "queueFs" | "alive" | "onUnread" | "parentOf" | "self">> & { onRung: Set<number>, held: Set<number> }} options
 * @returns {(LaunchName & { peakMb: number })[]}
 */
function readDirectCharges(
	suiteDir,
	{ queueFs, alive, onUnread, parentOf, self, onRung, held },
) {
	const dir = directDirOf(suiteDir);
	const { markers, error } = readMarkers(dir, queueFs);
	if (error) onUnread(dir, error);
	return markers
		.map((m) => m.record)
		.filter(
			(r) =>
				r.spawned === true &&
				r.pid !== self &&
				!onRung.has(r.pid) &&
				!isMarkerStale(r, { alive }) &&
				!readAncestorsOf(r.pid, { parentOf }).some((a) => held.has(a)),
		)
		.map((r) => ({ ...launchNameOf(r, dir), peakMb: peakMbOf(QUEUE_NAME, r) }));
}

/**
 * @param {{ pid: number, args: string }[]} runners
 * @param {string | null} rungQueue
 * @param {(pid: number) => number} parentOf
 * @returns {Set<number>}
 */
function readRungPids(runners, rungQueue, parentOf) {
	if (rungQueue === null) return new Set();
	return new Set(
		runners
			.filter((r) => runnerOf(r.args)?.queue === rungQueue)
			.flatMap(({ pid }) => [pid, ...readAncestorsOf(pid, { parentOf })]),
	);
}

/**
 * @param {string} what
 * @param {unknown} error
 */
function logClimbUnread(what, error) {
	require("./arbiter-core.js").logError(
		"suite-queue.js",
		error,
		`${what} unreadable — its launches' climb charged none`,
	);
}

/** @param {string} args */
function pytestWorkersOf(args) {
	const value = /(?:^| )(?:-n[ =]?|--numprocesses[ =])(\S+)/.exec(args)?.[1];
	if (value === "auto" || value === "logical") return os.availableParallelism();
	const workers = Number(value);
	return Number.isInteger(workers) && workers > 0 ? workers : 0;
}

/** @param {string} args */
const isNodeLine = (args) => /^ *(\S*\/)?node(js)?( |$)/.test(args);

/** @param {string} args */
const isOtherSuiteLine = (args) =>
	isOtherRunner(args.trim().split(/\s+/), NO_HOST_PORTS.runners);

/** @param {string} script */
const buildNodeScriptLine = (script) =>
	new RegExp(
		String.raw`^ *(\S*\/)?node(js)?${NODE_OPTIONS_PATTERN} +(\S*\/)?scripts\/${escapeRe(script)}( |$)`,
	);

const DISPATCHER_LINE = buildNodeScriptLine("precommit-dispatch.js");
const BIOME_WRAPPER_LINES = [
	buildNodeScriptLine("biome-staged.js"),
	buildNodeScriptLine("biome-run.mts"),
];
const BIOME_BINARY_LINE =
	/^ *\S*\/@biomejs\/cli-[^/ ]+\/biome(\.exe)?( +(?!(lsp-proxy|__run_server|start|stop)( |$))\S|$)/;

/** @param {string} args */
const isDispatcherLine = (args) => DISPATCHER_LINE.test(args);
/** @param {string} args */
const isLandingDispatcherLine = (args) =>
	isDispatcherLine(args) && / --gates=range( |$)/.test(args);
/** @param {string} args */
const isBiomeWrapperLine = (args) =>
	BIOME_WRAPPER_LINES.some((line) => line.test(args));
/** @param {string} args */
const isBiomeLine = (args) =>
	isBiomeWrapperLine(args) || BIOME_BINARY_LINE.test(args);

const PRECOMMIT_STAGES = [
	{
		isLine: isLandingDispatcherLine,
		chargeMb: launchChargeMb({ kind: "precommit-dispatch", landing: true }),
	},
	{
		isLine: isDispatcherLine,
		chargeMb: launchChargeMb({ kind: "precommit-dispatch" }),
	},
	{
		isLine: isBiomeLine,
		chargeMb: launchChargeMb({ kind: "biome" }),
	},
];

/**
 * @type {{ queue: string | null, isRunner: (args: string) => boolean, peakMbOf: (row: { pid: number, args: string }, carriedOf: typeof readCarriedWeightOf) => number }[]}
 */
const RUNNERS = [
	{
		queue: QUEUE_NAME,
		isRunner: isVitestRunnerLine,
		peakMbOf: ({ pid, args }, carriedOf) =>
			peakMbOf(QUEUE_NAME, vitestLineSize(args, carriedOf(pid))),
	},
	{
		queue: QUEUE_NAME,
		isRunner: (args) => isOtherSuiteLine(args) && isNodeLine(args),
		peakMbOf: () => launchChargeMb({ kind: "node-test" }),
	},
	{
		queue: QUEUE_NAME,
		isRunner: (args) => isOtherSuiteLine(args) && !isNodeLine(args),
		peakMbOf: ({ args }) =>
			launchChargeMb({ kind: "pytest", workers: pytestWorkersOf(args) }),
	},
	{
		queue: TSC_QUEUE_NAME,
		isRunner: isTscRunner,
		peakMbOf: (row) => runnerPeakMb(row),
	},
	{
		queue: null,
		isRunner: (args) => isNextRunnerLine("build", args),
		peakMbOf: () => launchChargeMb({ kind: "next-build" }),
	},
	...PRECOMMIT_STAGES.map(({ isLine, chargeMb }) => ({
		queue: null,
		isRunner: isLine,
		peakMbOf: () => chargeMb,
	})),
];

/** @param {string} args */
const runnerOf = (args) => RUNNERS.find((r) => r.isRunner(args));

/**
 * @param {string[]} words
 * @returns {number | undefined}
 */
function queuedRunnerPeakMb(words) {
	const args = words.join(" ");
	if (suiteLaunchKind(words, NO_HOST_PORTS)?.kind === "npm-py")
		return launchChargeMb({
			kind: "pytest",
			workers: pytestWorkersOf(args) || TEST_PY_WORKERS,
		});
	const runner = runnerOf(args);
	if (runner?.queue !== QUEUE_NAME || runner.isRunner === isVitestRunnerLine)
		return;
	return runner.peakMbOf({ pid: 0, args }, readCarriedWeightOf);
}

/**
 * @param {string[]} queueDirs
 * @param {Required<Pick<ClimbOptions, "queueFs" | "alive" | "onUnread" | "ps" | "parentOf">> & { directQueue?: string | null }} options
 * @returns {{ runners: { pid: number, args: string }[], unmarked: { pid: number, args: string }[] }}
 */
function readUnmarkedRunners(
	queueDirs,
	{ queueFs, alive, onUnread, ps, parentOf, directQueue = null },
) {
	const none = { runners: [], unmarked: [] };
	const [firstDir] = queueDirs;
	if (firstDir === undefined) return none;
	const tempRoot = path.dirname(firstDir);
	const listing = ps();
	if (!listing.ok) {
		onUnread("ps", listing.error);
		return none;
	}
	const runners = listing.rows.flatMap(({ pid, args }) =>
		pid !== null && runnerOf(args) ? [{ pid, args }] : [],
	);
	if (runners.length === 0) return none;
	const runnerPids = new Set(runners.map((r) => r.pid));
	const queues = ADMITTING_QUEUES.map((name) => path.join(tempRoot, name));
	const markerPids = new Set(
		[
			...queues.map((dir) => ({
				dir,
				reported: queueDirs.includes(dir) || dir === directQueue,
			})),
			{
				dir: directDirOf(path.join(tempRoot, QUEUE_NAME)),
				reported: directQueue !== null,
			},
		].flatMap(({ dir, reported }) => {
			const { markers, error } = readMarkers(dir, queueFs);
			if (error && !reported) onUnread(dir, error);
			return markers
				.map((m) => m.record)
				.filter((r) => !isMarkerStale(r, { alive }))
				.map((r) => r.pid);
		}),
	);
	const unmarked = runners.filter(
		({ pid }) =>
			!markerPids.has(pid) &&
			!readAncestorsOf(pid, { parentOf }).some(
				(a) => markerPids.has(a) || runnerPids.has(a),
			),
	);
	return { runners, unmarked };
}

/**
 * @param {Pick<ClimbOptions, "queueFs" | "alive" | "ps" | "parentOf">} [options]
 * @returns {import("./admission.js").Precommits}
 */
function readLivePrecommits({
	queueFs = fs,
	alive = pidAlive,
	ps = readPs,
	parentOf = readParentOf,
} = {}) {
	/** @type {import("./admission.js").UnreadReserve | null} */
	let unread = null;
	const { unmarked } = readUnmarkedRunners(
		[defaultQueueDir(), ...peerQueueDirs(defaultQueueDir())],
		{
			queueFs,
			alive,
			onUnread: (what, error) => {
				if (what === "ps")
					unread = {
						why: `one pre-commit stage's peak: \`ps\` would not list (${error instanceof Error ? error.message : String(error)})`,
						chargeMb: Math.max(
							...PRECOMMIT_STAGES.map(({ chargeMb }) => chargeMb),
						),
					};
			},
			ps,
			parentOf,
		},
	);
	return {
		live: unmarked.flatMap(({ pid, args }) => {
			const stage = PRECOMMIT_STAGES.find(({ isLine }) => isLine(args));
			return stage ? [{ pid, chargeMb: stage.chargeMb }] : [];
		}),
		unread,
	};
}

/**
 * @param {string} queueDir
 * @param {ClimbOptions} [options]
 */
const readPeerClimbMb = (queueDir, options) =>
	readClimbMb(
		climbQueueDirs(queueDir),
		path.basename(queueDir) === QUEUE_NAME
			? { ...options, directQueue: queueDir, rungQueue: QUEUE_NAME }
			: options,
	);

/**
 * @param {ClimbScope} scope
 * @param {ClimbOptions} [options]
 */
const readQueuesClimbMb = (scope, options) =>
	readClimbMb([defaultQueueDir(), ...peerQueueDirs(defaultQueueDir())], {
		...options,
		rungQueue: scope === "off-rung" ? QUEUE_NAME : null,
	});

/**
 * @param {number} pid
 * @returns {number}
 */
function readStartTimeOf(pid) {
	const ticks = Number(readStatFields(pid)?.[FIELD.start]);
	return Number.isFinite(ticks) ? ticks : 0;
}

/**
 * @param {{ pid: number, start?: number }} record
 * @param {{ alive?: (pid: number) => boolean, startTime?: (pid: number) => number }} [options]
 * @returns {boolean}
 */
function isMarkerStale(
	record,
	{ alive = pidAlive, startTime = readStartTimeOf } = {},
) {
	if (!alive(record.pid)) return true;
	if (typeof record.start !== "number" || record.start <= 0) return false;
	const current = startTime(record.pid);
	return current > 0 && current !== record.start;
}

/**
 * @param {string} dir
 * @param {MarkerFs} [fsImpl]
 * @returns {{ markers: { file: string, record: QueueRecord }[], error: unknown }}
 */
function readMarkers(dir, fsImpl = fs) {
	let names;
	try {
		names = fsImpl.readdirSync(dir);
	} catch (error) {
		if (caught(error).code === "ENOENT") return { markers: [], error: null };
		return { markers: [], error };
	}
	/** @type {{ file: string, record: QueueRecord }[]} */
	const markers = [];
	for (const name of names) {
		if (!String(name).startsWith(QUEUE_PREFIX)) continue;
		const file = path.join(dir, String(name));
		/** @type {unknown} */
		let record;
		try {
			record = JSON.parse(fsImpl.readFileSync(file, "utf8"));
		} catch {
			continue;
		}
		if (!isQueueRecord(record)) continue;
		markers.push({ file, record });
	}
	return { markers, error: null };
}

/**
 * @param {{ queueDir?: string, queueFs?: typeof fs, pid?: number, clock?: () => number, at?: number, role?: string, chargeMb?: number, weight?: import("./suite-handoff.js").CarriedWeight, kind?: PartKind, holder?: SeatHolder | TscHolder, session?: string | null, env?: NodeJS.ProcessEnv }} [options]
 * @returns {{ file: string, placeSession: string | null }}
 */
function queueJoin({
	queueDir = defaultQueueDir(),
	queueFs = fs,
	pid = process.pid,
	clock = Date.now,
	at = clock(),
	role,
	chargeMb,
	weight,
	kind,
	holder,
	session,
	env = process.env,
} = {}) {
	const part = weight ? weighCarried(weight).part : false;
	const placeSession = placeSessionOf({ session, holder, env });
	const files = part ? weight?.resolvedFiles : undefined;
	const file = path.join(queueDir, `${QUEUE_PREFIX}${pid}.json`);
	try {
		writeFileAtomic(
			file,
			JSON.stringify({
				pid,
				at,
				start: readStartTimeOf(pid),
				...(role ? { role } : {}),
				...(chargeMb === undefined ? {} : { chargeMb }),
				...(part ? { part } : {}),
				...(part && kind ? { kind } : {}),
				...(typeof files === "number" ? { files } : {}),
				...holder,
				session: placeSession ?? undefined,
			}),
			{ mkdir: true, fs: queueFs },
		);
		return { file, placeSession };
	} catch {
		return { file: "", placeSession: null };
	}
}

/**
 * @param {string} file
 * @param {{ spawned?: true, memoryRungMb?: number, enteredAt?: number, chargeMb?: number } & { [K in MarkerStamp]?: boolean }} fields
 */
function stampMarker(file, fields, { queueFs = fs }) {
	if (!file) return;
	ignoreFailure(() => {
		const record = {
			...asObject(JSON.parse(String(queueFs.readFileSync(file, "utf8")))),
			...fields,
		};
		for (const stamp of MARKER_STAMPS) if (!record[stamp]) delete record[stamp];
		writeFileAtomic(file, JSON.stringify(record), { fs: queueFs });
	});
}

/** @typedef {{ pid: number, at: number, enteredAt?: number }} QueuePlace */

/** @param {QueuePlace} r */
const queuedAt = (r) => r.enteredAt ?? r.at;

/**
 * @param {QueuePlace} a
 * @param {QueuePlace} b
 */
function joinedBefore(a, b) {
	const x = queuedAt(a);
	const y = queuedAt(b);
	return x < y || (x === y && a.pid < b.pid);
}

/**
 * @param {{ session?: string | null, holder?: SeatHolder | TscHolder, env?: NodeJS.ProcessEnv }} join
 * @returns {string | null}
 */
function placeSessionOf({ session, holder, env = process.env }) {
	if (isLanderRun(env)) return null;
	return session || holder?.session || null;
}

/** @param {QueueRecord} r */
const hasPlace = (r) => r.admitted === true || r.spawned === true;

/**
 * @template {{ pid: number }} T
 * @param {number} held
 * @param {T[]} waiting
 * @param {(w: T) => number} joinedAt
 * @returns {{ entered: T[], over: T[] }}
 */
function splitPlaces(held, waiting, joinedAt) {
	const ordered = [...waiting].sort(
		(a, b) => joinedAt(a) - joinedAt(b) || a.pid - b.pid,
	);
	const free = Math.max(0, SESSION_PLACES - held);
	return { entered: ordered.slice(0, free), over: ordered.slice(free) };
}

/**
 * @param {QueueRecord[]} live
 * @returns {Map<number, QueueRecord[]>}
 */
function sessionCapped(live) {
	/** @type {Map<string, QueueRecord[]>} */
	const bySession = new Map();
	for (const r of live)
		if (typeof r.session === "string" && r.session)
			bySession.set(r.session, [...(bySession.get(r.session) ?? []), r]);
	/** @type {Map<number, QueueRecord[]>} */
	const capped = new Map();
	for (const group of bySession.values()) {
		const holding = group.filter(hasPlace);
		const { entered, over } = splitPlaces(
			holding.length,
			group.filter((r) => !hasPlace(r)),
			(r) => r.at,
		);
		const places = [...holding, ...entered];
		for (const r of over) capped.set(r.pid, places);
	}
	return capped;
}

/**
 * @param {QueueRecord} r
 * @param {string} queue
 * @returns {SessionPlace}
 */
function placeOf(r, queue) {
	return { pid: r.pid, kind: placeKindOf(r, queue), state: placeStateOf(r) };
}

/** @param {QueueRecord} r @param {string} queue */
function placeKindOf(r, queue) {
	if (queue === TSC_QUEUE_NAME) return "tsc";
	if (queue === BROWSER_QUEUE_NAME) return "browser check";
	if (queue === LARGE_QUEUE_NAME) return "large job";
	return r.role === GATE_ROLE ? "gate seat" : waiterOf(r);
}

/**
 * @param {QueueRecord} r
 * @returns {SessionPlace["state"]}
 */
function placeStateOf(r) {
	if (r.spawned) return "running";
	return r.admitted ? "admitted" : "waiting";
}

/**
 * @param {{ queueDir?: string, queueFs?: typeof fs, pid?: number, alive?: (pid: number) => boolean }} [options]
 * @returns {SessionCapHold | null}
 */
function readSessionCap({
	queueDir = defaultQueueDir(),
	queueFs = fs,
	pid = process.pid,
	alive = pidAlive,
} = {}) {
	const { markers, error } = readMarkers(queueDir, queueFs);
	if (error) return null;
	const live = markers
		.map((m) => m.record)
		.filter((r) => r.pid === pid || !isMarkerStale(r, { alive }));
	const places = sessionCapped(live).get(pid);
	if (!places) return null;
	const queue = path.basename(queueDir);
	return {
		limb: "session-cap",
		places: places.map((r) => placeOf(r, queue)),
	};
}

/**
 * @param {string} file
 * @param {{ queueDir?: string, queueFs?: typeof fs, pid?: number, alive?: (pid: number) => boolean }} [options]
 * @returns {Admission}
 */
function queueAdmit(
	file,
	{
		queueDir = defaultQueueDir(),
		queueFs = fs,
		pid = process.pid,
		alive = pidAlive,
	} = {},
) {
	stampMarker(file, { admitted: true }, { queueFs });
	if (!file) return "admitted";
	const { markers, error } = readMarkers(queueDir, queueFs);
	if (error) return "admitted";
	const records = markers.map((m) => m.record);
	const mine = records.find((r) => r.pid === pid);
	const rivals = openAdmissions(records, queueDir, { pid, queueFs, alive });
	if (!mine || rivals.length === 0) return "admitted";
	stampMarker(file, { admitted: false }, { queueFs });
	return rivals.some((r) => joinedBefore(r, mine)) ? "behind" : "ahead";
}

/**
 * @param {string} file
 * @param {QueueOptions} [options]
 * @param {SpawnCharge} [charge]
 */
function queueSpawned(file, options = {}, { chargeMb } = {}) {
	stampMarker(
		file,
		{ spawned: true, ...(chargeMb === undefined ? {} : { chargeMb }) },
		options,
	);
}

/**
 * @param {{ weight: import("./suite-handoff.js").CarriedWeight, queueDir?: string, queueFs?: typeof fs, pid?: number, clock?: () => number, alive?: (pid: number) => boolean }} options
 * @returns {{ spawned: (charge?: SpawnCharge) => void, leave: () => void }}
 */
function directMark({
	weight,
	queueDir = defaultQueueDir(),
	queueFs = fs,
	pid = process.pid,
	clock = Date.now,
	alive = pidAlive,
}) {
	const dir = directDirOf(queueDir);
	for (const { file, record } of readMarkers(dir, queueFs).markers)
		if (isMarkerStale(record, { alive }))
			ignoreFailure(() => queueFs.unlinkSync(file));
	const { file } = queueJoin({ queueDir: dir, queueFs, pid, clock, weight });
	stampMarker(file, { spawned: true }, { queueFs });
	return {
		spawned: ({ chargeMb, weight: weighed } = {}) => {
			const charged = chargeMb ?? (weighed && weightPeakMb(weighed));
			if (charged !== undefined)
				stampMarker(file, { chargeMb: charged }, { queueFs });
		},
		leave: () => queueLeave(file, { queueFs }),
	};
}

/**
 * @param {{ queueDir?: string, queueFs?: typeof fs, pid?: number, alive?: (pid: number) => boolean, parentOf?: (pid: number) => number }} [options]
 * @returns {boolean}
 */
function isUnderAdmittedRun({
	queueDir = defaultQueueDir(),
	queueFs = fs,
	pid = process.pid,
	alive = pidAlive,
	parentOf = readParentOf,
} = {}) {
	const ancestors = new Set(readAncestorsOf(pid, { parentOf }));
	return [queueDir, directDirOf(queueDir)].some((dir) =>
		readMarkers(dir, queueFs).markers.some(
			({ record }) =>
				record.spawned === true &&
				ancestors.has(record.pid) &&
				!isMarkerStale(record, { alive }),
		),
	);
}

/** @param {import("./suite-handoff.js").CarriedWeight} weight */
function weightPeakMb(weight) {
	const { part } = weighCarried(weight);
	const files = weight.resolvedFiles;
	return peakMbOf(QUEUE_NAME, part && files !== null ? { part, files } : {});
}

/** @typedef {{ climbLaunches?: ClimbLaunch[] }} HeldLaunches */

/**
 * @param {string} file
 * @param {Parameters<typeof queueAdmit>[1] & Parameters<typeof readPeerClimbMb>[1] & { clock?: () => number, placed?: boolean }} [options]
 * @returns {{ admit: () => Admission, climbMb: () => number, sessionCap: () => SessionCapHold | null, onClimbHeld: (climbMb: number) => void, onHeldS: (heldS: NonNullable<WaitHold["heldS"]>) => void, onMemoryRung: (rungMb: number) => void, polledHold: () => WaitHold & HeldLaunches, hearClimb: <T>(read: () => T) => T, heldLaunches: () => HeldLaunches } & Required<HoldListeners>}
 */
function queueStamps(file, options = {}) {
	let climbHeldMb = 0;
	/** @type {Map<number, ClimbLaunch[]>} */
	const polledClimbs = new Map();
	/** @type {ClimbLaunch[] | undefined} */
	let climbLaunches;
	/** @type {NonNullable<WaitHold["heldS"]>} */
	let heldS = {};
	let capped = false;
	/**
	 * @template T
	 * @param {() => T} read
	 * @returns {T}
	 */
	const hearClimb = (read) =>
		climbReads.run((mb, launches) => polledClimbs.set(mb, launches), read);
	/** @returns {HeldLaunches} */
	const heldLaunches = () => (climbLaunches ? { climbLaunches } : {});
	return {
		hearClimb,
		heldLaunches,
		onClimbHeld: (climbMb) => {
			climbHeldMb = climbMb;
			climbLaunches = polledClimbs.get(climbMb);
		},
		onHeldS: (secs) => {
			heldS = secs;
		},
		sessionCap: () => {
			if (!file || options.placed !== true) return null;
			const hold = readSessionCap(options);
			if (hold) capped = true;
			else if (capped) {
				capped = false;
				stampMarker(
					file,
					{ enteredAt: (options.clock ?? Date.now)() },
					options,
				);
			}
			return hold;
		},
		onMemoryRung: (rungMb) =>
			stampMarker(file, { memoryRungMb: rungMb }, options),
		polledHold: () => ({
			...(climbHeldMb > 0 ? { climbMb: climbHeldMb, ...heldLaunches() } : {}),
			...(heldS.peer ? { peerS: heldS.peer } : {}),
			...(heldS["session-cap"] ? { sessionCapS: heldS["session-cap"] } : {}),
			...(Object.keys(heldS).length > 0 ? { heldS } : {}),
		}),
		admit: () => queueAdmit(file, options),
		...buildHoldListeners(
			(stamp) => (held) => stampMarker(file, { [stamp]: held }, options),
		),
		climbMb: () => {
			polledClimbs.clear();
			return hearClimb(() =>
				readPeerClimbMb(options.queueDir ?? defaultQueueDir(), options),
			);
		},
	};
}

/**
 * #5555
 * @param {{ queueDir?: string, queueFs?: MarkerFs, alive?: (pid: number) => boolean }} options
 * @returns {{ name: string, record: QueueRecord }[]}
 */
function readLiveWaiters({
	queueDir = defaultQueueDir(),
	queueFs = fs,
	alive = pidAlive,
}) {
	return [
		{ dir: queueDir, name: QUEUE_NAME },
		...peerQueueDirs(queueDir).map((dir) => ({
			dir,
			name: path.basename(dir),
		})),
	].flatMap(({ dir, name }) =>
		readMarkers(dir, queueFs)
			.markers.filter(({ record }) => !isMarkerStale(record, { alive }))
			.map(({ record }) => ({ name, record })),
	);
}

/**
 * @param {{ queueDir?: string, queueFs?: MarkerFs, alive?: (pid: number) => boolean }} [options]
 * @returns {number}
 */
function readTestsHeldOnWindows(options = {}) {
	return readLiveWaiters(options).filter(
		({ record }) => record.windowsHeld === true,
	).length;
}

/**
 * #5555
 * @param {{ queueDir?: string, queueFs?: MarkerFs, alive?: (pid: number) => boolean }} [options]
 * @returns {import("./admission.js").HeldRuns}
 */
function readTestsHeldOnMemory(options = {}) {
	return readLiveWaiters(options)
		.filter(({ record }) => isMemoryHeldWaiter(record))
		.map(({ name, record: r }) => ({
			pid: r.pid,
			chargeMb: peakMbOf(name, r),
			...(Number.isFinite(r.memoryRungMb)
				? { rungMb: Number(r.memoryRungMb) }
				: {}),
		}));
}

/** @param {QueueRecord} r */
const isMemoryHeldWaiter = (r) =>
	r.memoryHeld === true &&
	r.role === undefined &&
	r.admitted !== true &&
	r.spawned !== true;

/**
 * #5703
 * @param {{ queueDir?: string, queueFs?: MarkerFs, alive?: (pid: number) => boolean, unreadMb: () => number }} options
 * @returns {import("./admission.js").Typechecks}
 */
function readLiveTypechecks({
	queueDir = defaultTscQueueDir(),
	queueFs = fs,
	alive = pidAlive,
	unreadMb,
}) {
	const { markers, error } = readMarkers(queueDir, queueFs);
	if (error !== null)
		return {
			live: [],
			unread: {
				why: `the type-check queue ${queueDir} would not read (${caught(error).message})`,
				chargeMb: unreadMb(),
			},
		};
	return {
		live: markers
			.map((m) => m.record)
			.filter((r) => !isMarkerStale(r, { alive }) && !isMemoryHeldWaiter(r))
			.map((r) => ({
				pid: r.pid,
				chargeMb: peakMbOf(TSC_QUEUE_NAME, r),
				spawned: r.spawned === true,
			})),
		unread: null,
	};
}

/**
 * @returns {import("./admission.js").ChargedLive}
 */
function readLiveBrowserChecks() {
	const queueDir = defaultBrowserQueueDir();
	const { markers, error } = readMarkers(queueDir);
	return {
		live: markers
			.map((m) => m.record)
			.filter((r) => hasPlace(r) && !isMarkerStale(r))
			.map((r) => ({
				pid: r.pid,
				chargeMb: peakMbOf(BROWSER_QUEUE_NAME, r),
			})),
		unread:
			error === null
				? null
				: {
						why: `the browser-check queue ${queueDir} would not read (${caught(error).message})`,
						chargeMb: peakMbOf(BROWSER_QUEUE_NAME, {}),
					},
	};
}

/**
 * @returns {import("./admission.js").LargeJobs}
 */
function readLiveLargeJobs() {
	const queueDir = defaultLargeQueueDir();
	const { markers, error } = readMarkers(queueDir);
	const live = markers.map((m) => m.record).filter((r) => !isMarkerStale(r));
	return {
		pids: live.map((r) => r.pid),
		live: live
			.filter(hasPlace)
			.map((r) => ({
				pid: r.pid,
				chargeMb: peakMbOf(LARGE_QUEUE_NAME, r),
			})),
		unread:
			error === null
				? null
				: {
						why: `the large-job queue ${queueDir} would not read (${caught(error).message})`,
						chargeMb: peakMbOf(LARGE_QUEUE_NAME, {}),
					},
	};
}

const SEAT_ENV = "WFC_SUITE_SEAT";

/**
 * @typedef {{ pid: number, start?: number } & Record<string, unknown>} HeldRecord
 */

/**
 * @param {unknown} value
 * @returns {value is HeldRecord}
 */
const isHeldRecord = (value) => {
	const record = asObject(value);
	return typeof record?.pid === "number" && isOptionalNumber(record.start);
};
/**
 * @param {string} envName
 * @param {{ env?: NodeJS.ProcessEnv, queueFs?: typeof fs, pid?: number, alive?: (pid: number) => boolean, startTime?: (pid: number) => number, parentOf?: (pid: number) => number }} options
 * @returns {{ file: string, record: HeldRecord } | null}
 */
function heldMarker(
	envName,
	{
		env = process.env,
		queueFs = fs,
		pid = process.pid,
		alive = pidAlive,
		startTime = readStartTimeOf,
		parentOf = readParentOf,
	},
) {
	const file = env[envName];
	if (!file) return null;
	/** @type {unknown} */
	let record;
	try {
		record = JSON.parse(String(queueFs.readFileSync(file, "utf8")));
	} catch {
		return null;
	}
	if (!isHeldRecord(record) || isMarkerStale(record, { alive, startTime }))
		return null;
	return readAncestorsOf(pid, { parentOf }).includes(record.pid)
		? { file, record }
		: null;
}

/**
 * @param {Parameters<typeof heldMarker>[1]} [options]
 * @returns {string | null}
 */
function heldSeat(options = {}) {
	const held = heldMarker(SEAT_ENV, options);
	return held?.record.part === true && held.record.spawned === true
		? held.file
		: null;
}

/** @param {string} file */
function queueLeave(file, { queueFs = fs } = {}) {
	if (!file) return;
	ignoreFailure(() => queueFs.unlinkSync(file));
}

/**
 * @param {{ queueDir?: string, queueFs?: typeof fs, pid?: number, alive?: typeof pidAlive, slots?: number, clock?: () => number }} [options]
 * @returns {{ open: boolean, passed?: number, hold?: TurnHold }}
 */
function readTurn({
	queueDir = defaultQueueDir(),
	queueFs = fs,
	pid = process.pid,
	alive = pidAlive,
	slots = WHOLE_SUITE_MAX,
	clock = Date.now,
} = {}) {
	const { markers, error } = readMarkers(queueDir, queueFs);
	if (error) return { open: true };
	/** @type {QueueRecord[]} */
	const live = [];
	for (const { file: full, record } of markers) {
		if (record.pid !== pid && isMarkerStale(record, { alive })) {
			ignoreFailure(() => queueFs.unlinkSync(full));
			continue;
		}
		live.push(record);
	}
	sweepJoinFiles(queueDir, {
		queueFs,
		isStale: (r) => isMarkerStale(r, { alive }),
	});
	const mine = live.find((r) => r.pid === pid) ?? {
		pid,
		at: Number.POSITIVE_INFINITY,
	};
	const capped = sessionCapped(live);
	const ahead = live.filter((r) => joinedBefore(r, mine) && !capped.has(r.pid));
	const admissions = openAdmissions(live, queueDir, {
		pid,
		queueFs,
		alive,
	}).map(({ pid: holder, queue }) => ({ pid: holder, queue }));
	const peers = readPeerClimbHeld(queueDir, mine, { queueFs, alive });
	const now = clock();
	const { reasons, passed } = turnOf({
		waiter: waiterOf(mine),
		ahead,
		admissionOpen: admissions.length > 0,
		peerClimbHeld: peers.length > 0,
		slots,
		now,
	});
	if (reasons.length === 0) return { open: true, passed };
	if (reasons.includes("admitted"))
		return { open: false, hold: { limb: "admitted", holders: admissions } };
	if (reasons.includes("touched-claim"))
		return {
			open: false,
			hold: {
				limb: "claim",
				pids: ahead.filter((r) => hasFirstClaim(r, now)).map((r) => r.pid),
			},
		};
	if (reasons.length === 1 && reasons[0] === "peer-climb")
		return { open: false, hold: { limb: "peer", holders: peers } };
	return { open: false, hold: { limb: "fifo", pids: ahead.map((r) => r.pid) } };
}

/**
 * @param {{ queueDir?: string, queueFs?: typeof fs, pid?: number, alive?: typeof pidAlive }} [options]
 * @returns {{ position: number, holder: QueueRecord | null } | { position: null, holder: null, unread: string }}
 */
function readSlotPlace({
	queueDir = defaultQueueDir(),
	queueFs = fs,
	pid = process.pid,
	alive = pidAlive,
} = {}) {
	const { markers, error } = readMarkers(queueDir, queueFs);
	if (error)
		return { position: null, holder: null, unread: caught(error).message };
	const live = markers
		.map((m) => m.record)
		.filter((r) => r.pid === pid || !isMarkerStale(r, { alive }));
	const capped = sessionCapped(live);
	const whole = live
		.filter((r) => r.part !== true && (r.pid === pid || !capped.has(r.pid)))
		.sort((a, b) => Number(joinedBefore(b, a)) - Number(joinedBefore(a, b)));
	const mine = whole.find((r) => r.pid === pid) ?? {
		pid,
		at: Number.POSITIVE_INFINITY,
	};
	const ahead = whole.filter((r) => r.pid !== pid && joinedBefore(r, mine));
	return {
		position: ahead.length + 1,
		holder: whole.find((r) => r.pid !== pid && r.spawned === true) ?? null,
	};
}

/**
 * @param {string} seat
 * @param {{ queueDir?: string, queueFs?: typeof fs, pid?: number, alive?: typeof pidAlive }} [options]
 * @returns {{ turn: () => boolean, turnHold: () => TurnHold | undefined, release: () => void }}
 */
function peerClimbTurn(
	seat,
	{
		queueDir = defaultQueueDir(),
		queueFs = fs,
		pid = process.pid,
		alive = pidAlive,
	} = {},
) {
	/** @type {{ pid: number, queue: string }[]} */
	let holders = [];
	const read = () => {
		const { markers, error } = readMarkers(queueDir, queueFs);
		if (error) return [];
		const mine = markers.find(({ record }) => record.pid === pid)?.record ?? {
			pid,
			at: Number.POSITIVE_INFINITY,
		};
		return readPeerClimbHeld(queueDir, mine, { queueFs, alive });
	};
	return {
		turn: () => {
			holders = read();
			stampMarker(seat, { yielding: holders.length > 0 }, { queueFs });
			return holders.length === 0;
		},
		turnHold: () =>
			holders.length > 0 ? { limb: "peer", holders } : undefined,
		release: () => stampMarker(seat, { yielding: false }, { queueFs }),
	};
}

/**
 * @typedef {"fifo-whole" | "fifo-part" | "touched-claim" | "tsc-fifo" | "admitted" | "peer-climb"} TurnReason
 */
/**
 * @typedef {"whole" | "part" | "named" | "tsc"} TurnWaiter
 * @typedef {{ waiter: TurnWaiter, ahead: Pick<QueueRecord, "at" | "part" | "kind" | "spawned" | "memoryHeld" | "restHeld" | "windowsHeld">[], admissionOpen: boolean, peerClimbHeld?: boolean, slots: number, now: number }} TurnSnapshot
 */

/**
 * @param {PartKind | null | undefined} kind
 * @returns {PartKind}
 */
const partLaneOf = (kind) => (kind === "named" ? "named" : "touched");

/**
 * @param {Pick<QueueRecord, "part" | "kind">} record
 * @returns {TurnWaiter}
 */
function waiterOf(record) {
	if (record.part !== true) return "whole";
	return partLaneOf(record.kind) === "named" ? "named" : "part";
}

/**
 * @param {TurnSnapshot["ahead"][number]} r
 * @param {number} now
 */
const hasFirstClaim = (r, now) =>
	r.part === true &&
	partLaneOf(r.kind) === "touched" &&
	r.spawned !== true &&
	now - r.at >= PART_PASS_AGE_MS;

/**
 * @param {TurnSnapshot} snapshot
 * @param {{ partPass?: boolean, namedLane?: boolean }} [options]
 * @returns {{ reasons: TurnReason[], passed?: number }}
 */
function turnOf(
	{ waiter, ahead, admissionOpen, peerClimbHeld = false, slots, now },
	{ partPass = true, namedLane = true } = {},
) {
	/** @type {TurnReason[]} */
	const reasons = [];
	/** @type {number | undefined} */
	let passed;
	if (waiter === "part" || waiter === "named") {
		const part = partTurnOf(ahead, now, {
			named: waiter === "named" && namedLane,
			partPass,
		});
		if (part.reason) reasons.push(part.reason);
		else passed = part.passed;
	} else if (
		ahead.filter((r) => r.part !== true).length >= slots ||
		!ahead.every((r) => r.spawned === true)
	)
		reasons.push(waiter === "tsc" ? "tsc-fifo" : "fifo-whole");
	if (admissionOpen) reasons.push("admitted");
	if (peerClimbHeld) reasons.push("peer-climb");
	return reasons.length > 0 || passed === undefined
		? { reasons }
		: { reasons, passed };
}

/**
 * @param {TurnSnapshot["ahead"]} ahead
 * @param {number} now
 * @param {{ named: boolean, partPass: boolean }} lane
 * @returns {{ reason: TurnReason, passed?: undefined } | { reason?: undefined, passed: number }}
 */
function partTurnOf(ahead, now, { named, partPass }) {
	const waiting = ahead.filter((r) => r.part === true && r.spawned !== true);
	if (named)
		return ahead.some((r) => hasFirstClaim(r, now))
			? { reason: "touched-claim" }
			: { passed: waiting.length };
	const passable = (/** @type {TurnSnapshot["ahead"][number]} */ r) =>
		partPass &&
		(r.windowsHeld === true ||
			(r.memoryHeld === true &&
				(r.restHeld === true || now - r.at < PART_PASS_AGE_MS)));
	return waiting.every(passable)
		? { passed: waiting.length }
		: { reason: "fifo-part" };
}

/**
 * @param {Parameters<typeof readTurn>[0]} [options]
 * @returns {{ turn: () => boolean, turnHold: () => TurnHold | undefined, exitFields: (reason: WaitExitReason, heldBy?: WaitHold) => object }}
 */
function passingTurn(options = {}) {
	/** @type {number | undefined} */
	let passed;
	/** @type {TurnHold | undefined} */
	let hold;
	return {
		turn: () => {
			const reading = readTurn(options);
			passed = reading.passed;
			hold = reading.hold;
			return reading.open;
		},
		turnHold: () => hold,
		exitFields: (reason, heldBy) => ({
			...heldBy,
			...(reason === "opened" && passed !== undefined ? { passed } : {}),
		}),
	};
}

// #5679 guess
const PART_PASS_AGE_MS = 7 * 60 * 1000;

const QUEUE_SIGNALS = { SIGTERM: 143, SIGINT: 130, SIGHUP: 129 };

/** @typedef {{ onAdmission?: (admission: import("./part-suite-peak.js").PartAdmission) => void, capMb?: number, memoryJudged?: boolean }} GateReads */

/**
 * @param {string[] | null} words
 * @param {(command: string | null, weight: import("./suite-handoff.js").CarriedWeight | null, climbMb: number, reads: GateReads) => GateDenial | null} [read]
 * @param {import("./suite-handoff.js").CarriedWeight | null} [weight]
 * @param {{ climbMb?: number } & GateReads} [charge]
 * @returns {GateDenial | null}
 */
function gateDenies(
	words,
	read = (command, carried, climb, reads) =>
		require("./suite-concurrency-host.js").readGate(command, undefined, {
			weight: carried,
			climbMb: climb,
			allClimbMb: () => readQueuesClimbMb("all"),
			gateSeats: () => readGateSeats(),
			...reads,
		}),
	weight = null,
	{ climbMb = 0, ...gateReads } = {},
) {
	const command =
		words === null
			? null
			: ["node", VITEST_WRAPPER, ...words.map(shellQuote)].join(" ");
	try {
		return read(command, weight, climbMb, gateReads);
	} catch (err) {
		ignoreFailure(() =>
			require("./arbiter-core.js").logError(
				"suite-queue.js",
				err,
				"gate unreadable — the run proceeds",
			),
		);
		return null;
	}
}
/**
 * @typedef {{ on: (signal: NodeJS.Signals, listener: () => void) => unknown }} SignalEmitter
 * @typedef {{ waiting: () => boolean, logKilled: (signal: string) => void, leave: () => void, onSignal?: (signal: NodeJS.Signals, code: number) => boolean }} SignalSeat
 * @typedef {{ seats: Set<SignalSeat>, cleanups: Set<(signal: string) => void>, exit: (code: number) => void }} SignalHost
 */

/** @type {WeakMap<SignalEmitter, SignalHost>} */
const signalHosts = new WeakMap();

/**
 * @param {{ emitter?: SignalEmitter, exit?: (code: number) => void, cleanup?: (signal: string) => void }} options
 * @returns {SignalHost}
 */
function armSeatSignals({
	emitter = process,
	exit = (code) => process.exit(code),
	cleanup,
}) {
	let host = signalHosts.get(emitter);
	if (!host) {
		const armed = { seats: new Set(), cleanups: new Set(), exit };
		for (const [signal, code] of Object.entries(QUEUE_SIGNALS)) {
			const name = /** @type {NodeJS.Signals} */ (signal);
			emitter.on(name, () => releaseOnSignal(armed, name, code));
		}
		signalHosts.set(emitter, armed);
		host = armed;
	}
	if (cleanup) host.cleanups.add(cleanup);
	return host;
}

/**
 * @param {SignalHost} host
 * @param {NodeJS.Signals} signal
 * @param {number} code
 */
function releaseOnSignal(host, signal, code) {
	const seats = [...host.seats];
	const answered = seats.filter(
		(seat) => !seat.waiting() && seat.onSignal?.(signal, code),
	);
	if (answered.length > 0) return;
	for (const seat of seats) seat.logKilled(signal);
	for (const cleanup of host.cleanups) ignoreFailure(() => cleanup(signal));
	for (const seat of seats) seat.leave();
	host.exit(code);
}

/**
 * @param {{ queue?: QueueOptions & ClimbOptions, join?: false | { role?: string, at?: number, chargeMb?: number, weight?: import("./suite-handoff.js").CarriedWeight, kind?: PartKind, holder?: SeatHolder | TscHolder, session?: string | null, env?: NodeJS.ProcessEnv, clock?: () => number }, waitedMs?: number, turn?: () => boolean, logExit?: (reason: import("./queue-exit-log.js").QueueExitReason, waitMs: number, extra: object) => void, signals?: true | { emitter?: SignalEmitter, exit?: (code: number) => void, onSignal?: (signal: NodeJS.Signals, code: number) => boolean } }} options
 */
function queueSeat({
	queue = {},
	join = {},
	waitedMs = 0,
	turn,
	logExit,
	signals,
}) {
	const { file: ticket, placeSession } =
		join === false
			? { file: "", placeSession: null }
			: queueJoin({ ...queue, ...join });
	const stamps = queueStamps(ticket, {
		...queue,
		placed: placeSession !== null,
	});
	const passing = turn ? null : passingTurn(queue);
	/** @type {(reason: WaitExitReason, heldBy?: WaitHold) => object} */
	const exitFields = passing
		? passing.exitFields
		: (_reason, heldBy) => ({ ...heldBy });
	const started = monotonicMs() - waitedMs;
	let waiting = false;
	let held = true;
	/** @type {SignalHost | null} */
	let host = null;
	const onSignal = signals === true ? undefined : signals?.onSignal;
	const leave = () => {
		if (!onSignal) host?.seats.delete(entry);
		if (!held) return;
		held = false;
		queueLeave(ticket, queue);
	};
	/** @type {SignalSeat} */
	const entry = {
		waiting: () => waiting,
		logKilled: (signal) => {
			if (!waiting) return;
			waiting = false;
			logExit?.("killed", monotonicMs() - started, {
				signal,
				...stamps.polledHold(),
			});
		},
		leave,
		...(onSignal ? { onSignal } : {}),
	};
	if (signals) {
		host = armSeatSignals(signals === true ? {} : signals);
		host.seats.add(entry);
	}
	/**
	 * @param {Omit<SeatWaitOptions, "onExit"> & { admit?: () => Admission }} options
	 * @returns {Promise<WaitOutcome>}
	 */
	const wait = async ({
		gate,
		gateWords = null,
		gateRead,
		gateWeight = null,
		gateCapMb,
		...options
	}) => {
		waiting = true;
		/** @type {NonNullable<typeof gate>} */
		const judge =
			gate ??
			((charged, onAdmission) =>
				gateDenies(gateWords, gateRead, gateWeight, {
					climbMb: charged,
					onAdmission,
					capMb: gateCapMb,
				}));
		try {
			const outcome = await waitForGate({
				gate: (charged, onAdmission) =>
					stamps.hearClimb(() => judge(charged, onAdmission)),
				turn: passing ? passing.turn : turn,
				...(passing ? { turnHold: passing.turnHold } : {}),
				...options,
				...(waitedMs > 0 ? { waitedMs } : {}),
				...stamps,
				admit: options.admit ?? stamps.admit,
				onExit: (reason, waitMs, heldBy) => {
					waiting = false;
					logExit?.(reason, waitMs, {
						...exitFields(reason, heldBy),
						...(heldBy?.climbMb ? stamps.heldLaunches() : {}),
					});
				},
			});
			if (outcome !== "run") leave();
			return outcome;
		} catch (error) {
			leave();
			throw error;
		} finally {
			waiting = false;
		}
	};
	return {
		ticket,
		stamps,
		wait,
		spawned: (/** @type {SpawnCharge} */ charge = {}) =>
			queueSpawned(ticket, queue, charge),
		leave,
	};
}

/** @typedef {{ queueDir?: string, queueFs?: typeof fs, pid?: number, clock?: () => number, alive?: (pid: number) => boolean, slots?: number }} QueueOptions */
/** @typedef {ReturnType<typeof queueSeat>} QueueSeat */

/**
 * @param {string} role
 * @param {number} defaultMb
 * @param {string} [queueDir]
 * @returns {{ records: (QueueRecord & { chargeMb: number })[], unread: import("./admission.js").UnreadReserve | null }}
 */
function readLiveCharged(role, defaultMb, queueDir = defaultQueueDir()) {
	const { markers, error } = readMarkers(queueDir);
	return {
		records: markers
			.map((m) => m.record)
			.filter((r) => r.role === role && !isMarkerStale(r))
			.map((r) => ({
				...r,
				chargeMb: Number.isFinite(r.chargeMb) ? Number(r.chargeMb) : defaultMb,
			})),
		unread:
			error === null
				? null
				: {
						why: `the suite queue ${queueDir} would not read (${caught(error).message})`,
						chargeMb: defaultMb,
					},
	};
}

/**
 * @param {{ queueDir?: string }} [options]
 * @returns {import("./admission.js").Gates}
 */
function readLiveGateSeats({ queueDir } = {}) {
	const { records, unread } = readLiveCharged(
		GATE_ROLE,
		GATE_SEAT_DEFAULT_MB,
		queueDir,
	);
	return {
		live: records.map((r) => ({
			pid: r.pid,
			chargeMb: r.chargeMb,
			spawned: r.spawned === true,
			part: r.part === true,
		})),
		unread,
	};
}

/**
 * @param {{ queueDir?: string, parentOf?: (pid: number) => number }} [options]
 * @returns {import("./suite-ladder.js").GateSeats}
 */
function readGateSeats({ queueDir, parentOf = readParentOf } = {}) {
	const { live, unread } = readLiveGateSeats({ queueDir });
	const spawned = live.filter((g) => g.spawned);
	const holders = spawned.map((g) => g.pid);
	const part = spawned.filter((g) => g.part).length;
	return {
		count: holders.length - part,
		part,
		unread: unread?.why ?? null,
		under: (pid) =>
			pid !== null &&
			holders.length > 0 &&
			[pid, ...readAncestorsOf(pid, { parentOf })].some((p) =>
				holders.includes(p),
			),
	};
}

module.exports = {
	pytestWorkersOf,
	readGateSeats,
	readLiveGateSeats,
	readLiveTypechecks,
	readLiveBrowserChecks,
	PART_PASS_AGE_MS,
	partLaneOf,
	turnOf,
	waiterOf,
	SEAT_ENV,
	splitPlaces,
	heldMarker,
	heldSeat,
	readSlotPlace,
	defaultQueueDir,
	readStartTimeOf,
	isMarkerStale,
	isQueueRecord,
	readMarkers,
	readLiveCharged,
	readTestsHeldOnWindows,
	readTestsHeldOnMemory,
	readLiveLargeJobs,
	readQueuesClimbMb,
	readPeerClimbMb,
	readLivePrecommits,
	isBiomeWrapperLine,
	queuedRunnerPeakMb,
	gateDenies,
	peerClimbTurn,
	queueSeat,
	directMark,
	isUnderAdmittedRun,
	armSeatSignals,
};
