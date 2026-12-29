const path = require("node:path");
const { caught } = require("./caught.js");
const { parseJsonlRow } = require("./jsonl.js");
const { JsonlTail } = require("./jsonl-tail.mts");
const { partSuitePeak, sampleOf } = require("./part-suite-peak.js");

/**
 * @typedef {import("./part-suite-peak.js").PartKind} PartKind
 * @typedef {import("./part-suite-peak.js").RunSample} RunSample
 */

/** @param {string} line */
function sampleOfLine(line) {
	if (!line.includes('"memory":{') || !line.includes('"wholeSlot":false'))
		return null;
	const row = parseJsonlRow(line);
	return row ? sampleOf(row) : null;
}

/** @param {string} file */
function followLedger(file) {
	/** @type {RunSample[]} */
	const runs = [];
	const tail = new JsonlTail(file, {
		take: (line) => {
			const run = sampleOfLine(line);
			if (run) runs.push(run);
		},
		reset: () => {
			runs.length = 0;
		},
	});
	return {
		file,
		read: () => {
			tail.advance();
			const last = sampleOfLine(tail.unendedLine());
			return last ? [...runs, last] : runs;
		},
	};
}

/** @type {ReturnType<typeof followLedger> | null} */
let ledger = null;

/**
 * @param {string} file
 * @returns {{ runs: RunSample[] } | { why: string }}
 */
function readRuns(file) {
	if (ledger?.file !== file) ledger = followLedger(file);
	try {
		return { runs: ledger.read() };
	} catch (error) {
		ledger = null;
		const { code, message } = caught(error);
		return code === "ENOENT"
			? { runs: [] }
			: { why: `the run ledger: ${message}` };
	}
}

/**
 * @param {string} [root]
 */
function ledgerPath(root) {
	const { markersDir } = require("./marker-root.js");
	const { RUN_LEDGER } = require("./run-ledger.js");
	return path.join(markersDir(root), RUN_LEDGER);
}

/**
 * @param {{ kind: PartKind, files: number }} run
 * @param {{ root?: string, file?: string, now?: number }} options
 * @returns {{ peak: import("./part-suite-peak.js").PartPeak | null } | { why: string }}
 */
function readPartSuitePeak(run, options) {
	const now = options.now ?? Date.now();
	let file;
	try {
		file = options.file ?? ledgerPath(options.root);
	} catch (error) {
		return { why: `the run ledger's path: ${caught(error).message}` };
	}
	const read = readRuns(file);
	if ("why" in read) return read;
	return { peak: partSuitePeak(read.runs, { ...run, now }) };
}

module.exports = { readPartSuitePeak };
