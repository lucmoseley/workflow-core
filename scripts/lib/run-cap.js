const path = require("node:path");
const { caught } = require("./caught.js");
const { readGateRunsAt, wholeRunPeakMb } = require("./gate-seat.js");
const { repoRoot } = require("./git.js");
const { readJsonl } = require("./jsonl.js");
const { readWholePeak, runRecordFile } = require("./lander-run-record.js");
const { markersDir } = require("./marker-root.js");
const { WINDOW_MS } = require("./part-suite-peak.js");
const { appendRetained } = require("./retained-jsonl.js");
const { isTestFileWord } = require("./suite-launch.js");

const NAMED_RUN_LOG = ".named-run-peaks.jsonl";
// measured on 2,824 vitest runs: the highest of the last 5 fell at most 277 MB short, inside the rung's 300 MB margin, #8530
const LAST_RUNS = 5;
// measured: 1 run fell up to 677 MB short, #8530
const MIN_PASSES = 2;

/**
 * @typedef {{ command: string, files: string[] }} NamedRun
 * @typedef {NamedRun & { at: string, session: string | null, peakMb: number, code: number }} NamedRunRow
 * @typedef {{ gateLog: string | null, landerLog: string | null, namedRunLog: string | null }} CapLogs
 */

/** @returns {Omit<CapLogs, "gateLog">} */
function capLogPaths() {
	const canonical = repoRoot();
	return canonical
		? {
				landerLog: runRecordFile(canonical),
				namedRunLog: path.join(markersDir(canonical), NAMED_RUN_LOG),
			}
		: { landerLog: null, namedRunLog: null };
}

/** @param {string} word */
const isWholeFile = (word) => isTestFileWord(word) && !word.includes("::");

/**
 * @param {readonly string[]} words
 * @returns {NamedRun}
 */
const namedRunOf = (words) => ({
	command: words.filter((w) => !isWholeFile(w)).join(" "),
	files: words.filter(isWholeFile),
});

/** @param {readonly string[]} words */
const withoutFilter = (words) =>
	words
		.filter((w, i) => w !== "-k" && words[i - 1] !== "-k")
		.map((w) => (isTestFileWord(w) ? w.replace(/::.*$/s, "") : w));

/**
 * @param {readonly NamedRunRow[]} rows
 * @param {readonly string[]} words
 * @param {number} now
 * @returns {number | null}
 */
function namedRunPeakMb(rows, words, now) {
	const asked = [namedRunOf(words), namedRunOf(withoutFilter(words))];
	const covering = rows
		.filter(
			(r) =>
				Date.parse(r.at) >= now - WINDOW_MS &&
				asked.some(
					({ command, files }) =>
						r.command === command && files.every((f) => r.files.includes(f)),
				),
		)
		.slice(-LAST_RUNS);
	const passes = covering.filter((r) => r.code === 0);
	return passes.length < MIN_PASSES
		? null
		: Math.max(...covering.map((r) => r.peakMb));
}

/**
 * @param {string[] | null} named
 * @param {CapLogs} logs
 * @param {{ repo: string | null, now: number, log: (what: string) => void }} at
 * @returns {number | null}
 */
function readRunCapMb(named, logs, at) {
	const caps = [
		named === null ? null : readNamedPeak(named, logs.namedRunLog, at),
		readWholeCap(logs, at),
	].flatMap((mb) => mb ?? []);
	return caps.length > 0 ? Math.min(...caps) : null; // ruling:R8530-1
}

/**
 * @param {string[]} words
 * @param {string | null} file
 * @param {{ now: number, log: (what: string) => void }} at
 */
function readNamedPeak(words, file, { now, log }) {
	if (file === null) return null;
	try {
		const rows = /** @type {NamedRunRow[]} */ (readJsonl(file)?.rows ?? []);
		return namedRunPeakMb(rows, words, now);
	} catch (e) {
		log(
			`the named-run record ${file} would not read — the run not charged its files' own peak (#8530): ${caught(e).message}`,
		);
		return null;
	}
}

/**
 * @param {CapLogs} logs
 * @param {{ repo: string | null, now: number, log: (what: string) => void }} at
 * @returns {number | null}
 */
function readWholeCap({ gateLog, landerLog }, { repo, now, log }) {
	const runs = readGateRunsAt(gateLog);
	if (runs === null) {
		log(
			`the gate-run record ${gateLog} would not read — the run charged no whole-run peak (#5802)`,
		);
		return null;
	}
	const since = now - WINDOW_MS;
	const gate = wholeRunPeakMb(
		runs.filter((r) => Date.parse(r.at) >= since),
		repo,
	);
	const lander =
		landerLog === null ? null : readWholePeak(landerLog, { since });
	const landed = lander && "peakMb" in lander ? lander.peakMb : null;
	return gate === null || landed === null
		? (gate ?? landed)
		: Math.max(gate, landed);
}

/**
 * @param {string | null} file
 * @param {string[]} words
 * @param {Omit<NamedRunRow, keyof NamedRun>} reading
 * @returns {boolean}
 */
const recordNamedRun = (file, words, reading) =>
	appendRetained(file, { ...reading, ...namedRunOf(words) }, WINDOW_MS);

module.exports = {
	capLogPaths,
	namedRunPeakMb,
	readRunCapMb,
	recordNamedRun,
};
