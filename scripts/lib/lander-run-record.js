const path = require("node:path");
const { TREE_PEAK_SAMPLE_MS } = require("./admission.js");
const { readText } = require("./file-read.js");
const { parseJsonl, readJsonl } = require("./jsonl.js");
const { markersDir } = require("./marker-root.js");
const { DAY_MS, appendRetained } = require("./retained-jsonl.js");
const { writeFd } = require("./write-fd.js");

const RUN_RECORD = ".lander-runs.jsonl";
// guess, workflow-core#3323
const RUN_RECORD_RETAIN_MS = 90 * DAY_MS;
// guess, workflow-core#5705
const PEAK_RUNS = 20;
// guess, workflow-core#5705
const PEAK_RUN_FLOOR = 10;

/** @typedef {"local" | "actions"} TesterKind */

/**
 * @typedef {{sha: string, kind: "whole" | "named", files: number,
 *   shards: number, verdict: import("./queue-lander.js").Verdict["kind"],
 *   suiteSeconds: number}} RunCommon
 * @typedef {RunCommon & ({tester: "local", peakMb: number, samples: number,
 *       load: number | null, cores: number}
 *   | {tester: "actions", run: number, attempt: number})} RunLine
 */

/** @param {string} root */
const runRecordFile = (root) => path.join(markersDir(root), RUN_RECORD);

/**
 * @param {string} root
 * @param {RunLine} run
 */
function recordRun(root, run) {
	const file = runRecordFile(root);
	const landed = appendRetained(
		file,
		{ at: new Date().toISOString(), ...run },
		RUN_RECORD_RETAIN_MS,
	);
	if (!landed) writeFd(2, `lander: run record unwritten: ${file}\n`);
}

/** @param {number} samples */
const localSeconds = (samples) => (samples * TREE_PEAK_SAMPLE_MS) / 1000;

/**
 * @param {number[]} loads
 * @returns {number | null}
 */
const meanLoad = (loads) =>
	loads.length === 0
		? null
		: Math.round((loads.reduce((n, l) => n + l, 0) / loads.length) * 100) / 100;

/** @param {Record<string, unknown>} r */
const isJudgedWholeRun = (r) =>
	r.kind === "whole" && (r.verdict === "green" || r.verdict === "red");

/** @param {Record<string, unknown>} r */
const testerOf = (r) =>
	/** @type {TesterKind} */ (r.tester === "actions" ? "actions" : "local");

/** @param {Record<string, unknown>} r */
const suiteSecondsOf = (r) =>
	typeof r.suiteSeconds === "number"
		? r.suiteSeconds
		: localSeconds(Number(r.samples) || 0);

/**
 * @param {Record<string, unknown>} r
 * @returns {{mean: number, cores: number} | null}
 */
const loadOf = (r) =>
	typeof r.load === "number" && typeof r.cores === "number" && r.cores > 0
		? { mean: r.load, cores: r.cores }
		: null;

/**
 * @param {string} root
 * @returns {{tester: TesterKind, suiteSeconds: number}[]}
 */
function readWholeRuns(root) {
	/** @type {Record<string, unknown>[]} */
	const rows = readJsonl(runRecordFile(root))?.rows ?? [];
	return rows
		.filter(isJudgedWholeRun)
		.map((r) => ({ tester: testerOf(r), suiteSeconds: suiteSecondsOf(r) }))
		.reverse();
}

/**
 * @param {string} file
 * @returns {{at: string, sha: string, tester: TesterKind, perShardSeconds: number,
 *   load: {mean: number, cores: number} | null}[]}
 */
function readGreenWholeRuns(file) {
	/** @type {Record<string, unknown>[]} */
	const rows = readJsonl(file)?.rows ?? [];
	return rows
		.filter(
			(r) =>
				r.kind === "whole" &&
				r.verdict === "green" &&
				!Number.isNaN(Date.parse(String(r.at))),
		)
		.map((r) => ({
			at: String(r.at),
			sha: typeof r.sha === "string" ? r.sha : "",
			tester: testerOf(r),
			perShardSeconds: suiteSecondsOf(r) / Math.max(1, Number(r.shards) || 1), // ruling:R8389-1
			load: loadOf(r),
		}));
}

/**
 * @param {string} file
 * @param {{since?: number}} [window]
 * @returns {{peakMb: number} | {why: string, unreadable: boolean}}
 */
function readWholePeak(file, { since } = {}) {
	const read = readText(file);
	if (read.state === "unreadable")
		return {
			why: `the run record ${file} would not read (${read.message})`,
			unreadable: true,
		};
	/** @type {Record<string, unknown>[]} */
	const rows = read.state === "read" ? parseJsonl(read.data).rows : [];
	const peaks = rows
		.filter(
			(r) =>
				isJudgedWholeRun(r) &&
				r.tester !== "actions" &&
				typeof r.peakMb === "number" &&
				r.peakMb > 0 &&
				(since === undefined || Date.parse(String(r.at)) >= since),
		)
		.slice(-PEAK_RUNS)
		.map((r) => Number(r.peakMb));
	if (peaks.length < PEAK_RUN_FLOOR)
		return {
			why: `${peaks.length} measured local whole runs in ${file}, under the ${PEAK_RUN_FLOOR} a peak needs`,
			unreadable: false,
		};
	return { peakMb: Math.max(...peaks) };
}

module.exports = {
	RUN_RECORD_RETAIN_MS,
	localSeconds,
	meanLoad,
	readGreenWholeRuns,
	readWholePeak,
	readWholeRuns,
	recordRun,
	runRecordFile,
};
