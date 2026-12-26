const { FILE_BUDGET_MS, FILE_LIMIT_MS } = require("./suite-ceiling.js");

// guess, workflow-core#4283
const SWEEPS_JUDGED = 3;
// guess, workflow-core#8184
const SPARE_SWEEPS = 5;

/**
 * @typedef {{ readings: number, over: number }} Rule
 * @typedef {{ run: string, rows: { file: string, seconds: number|null }[] }} Sweep
 * @typedef {{ run: string, seconds: number }} Reading
 * @typedef {{ file: string, medianSeconds: number, readings: Reading[] }} FileTime
 * @typedef {{ file: string, readings: Reading[], overInARun: boolean }} Unjudged
 * @typedef {FileTime & { overLimit: boolean }} SlowFile
 * @typedef {{ isTimeable?: (file: string, run: string) => boolean, wanted?: number }} Wants
 */

/** @type {Rule} */
const MEDIAN_RULE = {
	readings: SWEEPS_JUDGED,
	over: Math.ceil(SWEEPS_JUDGED / 2),
};
// workflow-core#8184 measured 0.2 false listings a reading at 7 of 8, against 16 at a median of 3
/** @type {Rule} */
const SLOW_FILE_RULE = { readings: 8, over: 7 }; // ruling:R8184-1

/** @param {Sweep} sweep */
function timesOf(sweep) {
	/** @type {Map<string, number>} */
	const times = new Map();
	for (const r of sweep.rows)
		if (r.seconds !== null) times.set(r.file, r.seconds);
	return times;
}

/**
 * @param {Sweep[]} sweeps
 * @param {number} wanted
 */
function readingsByFile(sweeps, wanted) {
	const times = sweeps.map(timesOf);
	const files = new Set(times.slice(0, wanted).flatMap((t) => [...t.keys()]));
	/** @type {Map<string, Reading[]>} */
	const readings = new Map();
	for (const file of files) {
		/** @type {Reading[]} */
		const latest = [];
		for (const [i, t] of times.entries()) {
			const seconds = t.get(file);
			const sweep = sweeps[i];
			if (seconds === undefined || sweep === undefined) continue;
			latest.push({ run: sweep.run, seconds });
			if (latest.length === wanted) break;
		}
		readings.set(file, latest);
	}
	return readings;
}

/**
 * @param {Sweep[]} sweeps
 * @param {(file: string) => boolean} isTimeable
 * @param {number} wanted
 */
function wantsOlder(sweeps, isTimeable, wanted) {
	if (sweeps.length < wanted) return true;
	for (const [file, r] of readingsByFile(sweeps, wanted))
		if (r.length < wanted && isTimeable(file)) return true;
	return false;
}

/**
 * @param {string[]} runs
 * @param {(run: string) => Sweep|null} read
 * @param {Wants} [wants]
 * @returns {{ sweeps: Sweep[], passedOver: string[] }}
 */
function collect(
	runs,
	read,
	{ isTimeable = () => true, wanted = SWEEPS_JUDGED } = {},
) {
	/** @type {Sweep[]} */
	const sweeps = [];
	/** @type {string[]} */
	const passedOver = [];
	for (const run of runs) {
		if (
			sweeps.length >= wanted + SPARE_SWEEPS ||
			!wantsOlder(sweeps, (file) => isTimeable(file, run), wanted)
		)
			break;
		const sweep = read(run);
		if (sweep) sweeps.push(sweep);
		else passedOver.push(run);
	}
	return { sweeps, passedOver };
}

/** @param {number[]} xs */
function median(xs) {
	const s = [...xs].sort((a, b) => a - b);
	const lower = s[Math.ceil(s.length / 2) - 1] ?? 0;
	const upper = s[Math.floor(s.length / 2)] ?? 0;
	return (lower + upper) / 2;
}

/**
 * @param {FileTime} a
 * @param {FileTime} b
 */
const slowestFirst = (a, b) =>
	b.medianSeconds - a.medianSeconds || a.file.localeCompare(b.file);

/**
 * @param {Sweep[]} sweeps
 * @param {number} [limitMs]
 * @param {Rule} [rule]
 * @returns {{ judged: false, runs: string[] }
 *   | { judged: true, runs: string[], over: FileTime[], unjudged: Unjudged[] }}
 */
function judge(sweeps, limitMs = FILE_LIMIT_MS, rule = MEDIAN_RULE) {
	const runs = sweeps.map((s) => s.run);
	if (sweeps.length < rule.readings) return { judged: false, runs };
	/** @type {FileTime[]} */
	const over = [];
	/** @type {Unjudged[]} */
	const unjudged = [];
	for (const [file, readings] of readingsByFile(sweeps, rule.readings)) {
		const timesOver = readings.filter((r) => r.seconds * 1000 > limitMs).length;
		if (readings.length < rule.readings) {
			unjudged.push({ file, readings, overInARun: timesOver > 0 });
			continue;
		}
		if (timesOver >= rule.over)
			over.push({
				file,
				medianSeconds: median(readings.map((r) => r.seconds)),
				readings,
			});
	}
	over.sort(slowestFirst);
	unjudged.sort((a, b) => a.file.localeCompare(b.file));
	return { judged: true, runs, over, unjudged };
}

/**
 * @param {Sweep[]} sweeps
 * @returns {{ judged: false, runs: string[] } | { judged: true, over: SlowFile[] }}
 */
function judgeSlowFiles(sweeps) {
	const limit = judge(sweeps);
	if (!limit.judged) return limit;
	const slow = judge(sweeps, FILE_BUDGET_MS, SLOW_FILE_RULE);
	/** @type {Map<string, SlowFile>} */
	const byFile = new Map();
	for (const f of slow.judged ? slow.over : [])
		byFile.set(f.file, { ...f, overLimit: false });
	for (const f of limit.over) byFile.set(f.file, { ...f, overLimit: true });
	return { judged: true, over: [...byFile.values()].sort(slowestFirst) };
}

/** @param {string[]} runs */
const judgedNothing = (runs) =>
	`judged nothing: ${runs.length} run(s) with vitest reports readable${runs.length > 0 ? ` (${runs.join(", ")})` : ""}, ${MEDIAN_RULE.readings} needed to judge a file.`;

module.exports = {
	MEDIAN_RULE,
	SLOW_FILE_RULE,
	SWEEPS_JUDGED,
	collect,
	judge,
	judgeSlowFiles,
	judgedNothing,
	median,
	readingsByFile,
};
