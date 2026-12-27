const fs = require("node:fs");
const { writeFileAtomic } = require("./atomic-write.js");
const path = require("node:path");
const { pidAlive } = require("./arbiter-proc.js");
const { vitestRunner } = require("./vitest-runner.mts");
const { caught, ignoreFailure } = require("./caught.js");
const { asObject } = require("./json-shape.mts");
const { noop } = require("./noop.js");
const { durationClock, now } = require("./clock.js");
const { writeFd } = require("./write-fd.js");
const {
	ISOLATED_FLAG,
	SHARED_FLAG,
	launchRoute,
} = require("./launch-route.js");
const { shellQuote } = require("./sh-quote.mts");
const {
	defaultQueueDir,
	isMarkerStale,
	readStartTimeOf,
} = require("./suite-queue.js");

const RUN_PREFIX = "run-";

/** @type {"queue-run.js"} */
const QUEUE_RUNNER = "queue-run.js";
/** @type {"run-vitest"} */
const VITEST_RUNNER = "run-vitest";

/**
 * @typedef {import("./launch-route.js").LaunchRoute["kind"] | "shared" | "isolated" | "queued"} RunLane
 * @typedef {{ pid: number, startedAt: number, command: string, lane: RunLane }} InFlightRun
 * @typedef {{ pid: number, at: number, start?: number, session?: string, args?: string[], runner: Runner }} RunRecord
 * @typedef {"run-vitest" | "queue-run.js"} Runner
 * @typedef {{ queueDir?: string, alive?: (pid: number) => boolean, startTime?: (pid: number) => number }} InFlightOptions
 */

/**
 * @param {string[]} args
 * @returns {RunLane}
 */
function laneOf(args) {
	if (args.includes(SHARED_FLAG)) return "shared";
	if (args.includes(ISOLATED_FLAG)) return "isolated";
	const route = launchRoute(args, null);
	return route.source === "retest" ? "touched" : route.kind;
}

/**
 * @param {string[]} args
 * @returns {string}
 */
const commandOf = (args) => [vitestRunner(), ...args.map(shellQuote)].join(" ");

/**
 * @param {Runner} runner
 * @param {string[]} args
 * @returns {Pick<InFlightRun, "command" | "lane">}
 */
const describeRun = (runner, args) =>
	runner === QUEUE_RUNNER
		? {
				command: `${QUEUE_RUNNER} -- ${args.map(shellQuote).join(" ")}`,
				lane: "queued",
			}
		: { command: commandOf(args), lane: laneOf(args) };

/**
 * @param {{ session: string, args: string[], runner?: Runner, queueDir?: string, pid?: number, clock?: () => number, warn?: (s: string) => void }} run
 * @returns {() => void}
 */
function recordRun({
	session,
	args,
	runner = VITEST_RUNNER,
	queueDir = defaultQueueDir(),
	pid = process.pid,
	clock = now,
	warn = (s) => writeFd(2, s),
}) {
	const start = readStartTimeOf(pid);
	const file = path.join(queueDir, `${RUN_PREFIX}${pid}-${start}.json`);
	try {
		writeFileAtomic(
			file,
			JSON.stringify({
				pid,
				at: clock(),
				start,
				session,
				args,
				runner,
			}),
			{ mkdir: true },
		);
	} catch (e) {
		warn(
			`${runner}: could not write this run's record (${caught(e).message}), so a rerun or commit meanwhile is not refused, nor waited on (workflow-core#5716).\n`,
		);
		return noop;
	}
	return () => ignoreFailure(() => fs.rmSync(file, { force: true }));
}

/**
 * @param {string} file
 * @returns {RunRecord | null}
 */
function readRunRecord(file) {
	try {
		const record = asObject(JSON.parse(String(fs.readFileSync(file, "utf8"))));
		if (typeof record?.pid !== "number" || typeof record.at !== "number")
			return null;
		const { start, session, args, runner } = record;
		return {
			pid: record.pid,
			at: record.at,
			...(typeof start === "number" ? { start } : {}),
			...(typeof session === "string" ? { session } : {}),
			...(Array.isArray(args) ? { args: args.map(String) } : {}),
			runner: runner === QUEUE_RUNNER ? QUEUE_RUNNER : VITEST_RUNNER,
		};
	} catch {
		return null;
	}
}

/**
 * @param {string} file
 * @param {Required<Pick<InFlightOptions, "alive" | "startTime">>} probes
 * @returns {RunRecord | null}
 */
function readLiveRecordDeletingStale(file, probes) {
	const record = readRunRecord(file);
	if (!record) return null;
	if (!isMarkerStale(record, probes)) return record;
	ignoreFailure(() => fs.rmSync(file, { force: true }));
	return null;
}

/**
 * @param {string} session
 * @param {InFlightOptions} [options]
 * @returns {InFlightRun[] | null}
 */
function readInFlightRuns(
	session,
	{
		queueDir = defaultQueueDir(),
		alive = pidAlive,
		startTime = readStartTimeOf,
	} = {},
) {
	/** @type {string[]} */
	let names;
	try {
		names = fs.readdirSync(queueDir).map(String);
	} catch (error) {
		if (caught(error).code === "ENOENT") return [];
		return null;
	}
	/** @type {InFlightRun[]} */
	const runs = [];
	for (const name of names) {
		if (!name.startsWith(RUN_PREFIX)) continue;
		const record = readLiveRecordDeletingStale(path.join(queueDir, name), {
			alive,
			startTime,
		});
		if (!record || record.session !== session) continue;
		const args = Array.isArray(record.args) ? record.args.map(String) : [];
		runs.push({
			pid: record.pid,
			startedAt: record.at,
			...describeRun(record.runner, args),
		});
	}
	return runs.sort((a, b) => a.startedAt - b.startedAt || a.pid - b.pid);
}

/** @param {InFlightRun[]} runs */
const touchedRuns = (runs) => runs.filter((r) => r.lane === "touched");

const WAITED_LANES = new Set([
	"touched",
	"named",
	"changed",
	"isolated",
	"queued",
]);

/** @param {InFlightRun[]} runs */
const waitedRuns = (runs) => runs.filter((r) => WAITED_LANES.has(r.lane));

/** @param {InFlightRun[]} runs */
const runList = (runs) =>
	runs
		.map(
			(r) =>
				`PID ${r.pid}, started ${new Date(r.startedAt).toISOString()}, \`${r.command}\``,
		)
		.join("; ");

/** @param {InFlightRun[]} runs */
const stillInFlight = (runs) =>
	`this session's own touched test run${runs.length === 1 ? " is" : "s are"} still in flight — ${runList(runs)}`;

/**
 * @param {InFlightRun[]} runs
 * @returns {string}
 */
function rerunRefusal(runs) {
	const one = runs.length === 1;
	return `Not run: ${stillInFlight(runs)}. A second bare run reads the same files and repeats ${one ? "it" : "them"}. Wait for ${one ? "that run's notification" : "each run's notification"}, which brings its verdict, and act on that (workflow-core#5716).`;
}

/**
 * @param {InFlightRun[]} runs
 * @param {string} command
 * @returns {string}
 */
function commitRefusal(runs, command) {
	const one = runs.length === 1;
	return `pre-commit: ${stillInFlight(runs)} — so this commit is refused before '${command}' runs beside ${one ? "it" : "them"} (workflow-core#5716).\n  Commit again once ${one ? "that run ends" : "they end"}: its notification brings its verdict.\n`;
}

// guess, workflow-core#5716: copied from rule:job-holds-turn's 540 s waits
const WAIT_CEILING_S = 540;
// guess, workflow-core#5716: bg-run.sh wait polls every 2 s
const WAIT_POLL_MS = 2000;

/**
 * @template T
 * @typedef {{ verdict: "DONE" } | { verdict: "CEILING", ceilingS: number, held: T[] } | { verdict: "UNREAD" }} WaitResult
 */

/** @typedef {{ ceilingS?: number, pollMs?: number, clock?: () => number, sleep?: (ms: number) => Promise<void> }} WaitOptions */

/**
 * @template T
 * @param {() => T[] | null} readHeld
 * @param {WaitOptions} [options]
 * @returns {Promise<WaitResult<T>>}
 */
async function waitUntilNone(
	readHeld,
	{
		ceilingS = WAIT_CEILING_S,
		pollMs = WAIT_POLL_MS,
		clock = durationClock(),
		sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
	} = {},
) {
	const start = clock();
	while (true) {
		const held = readHeld();
		if (held === null) return { verdict: "UNREAD" };
		if (held.length === 0) return { verdict: "DONE" };
		if (clock() - start >= ceilingS * 1000)
			return { verdict: "CEILING", ceilingS, held };
		await sleep(pollMs);
	}
}

/**
 * @param {() => InFlightRun[] | null} read
 * @param {WaitOptions} [options]
 */
const waitForRuns = (read, options) =>
	waitUntilNone(() => {
		const runs = read();
		return runs === null ? null : waitedRuns(runs);
	}, options);

module.exports = {
	QUEUE_RUNNER,
	recordRun,
	commitRefusal,
	readInFlightRuns,
	rerunRefusal,
	runList,
	touchedRuns,
	waitForRuns,
	waitUntilNone,
};
