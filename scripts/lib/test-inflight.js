const fs = require("node:fs");
const { writeFileAtomic } = require("./atomic-write.js");
const { markersDir } = require("./marker-root.js");
const path = require("node:path");
const { ignoreFailure } = require("./caught.js");
const { asObject, stringMembers } = require("./json-shape.mts");
const { envNumber } = require("./env-number.mts");

/**
 * @typedef {{ open: { module: string, stage: string }[], finished: string[],
 *   scheduled: string[]|null, teardown: string|null }} InflightRecord
 * @typedef {{ beat: () => void, spent: () => boolean }} Pace
 */

const INFLIGHT_FILE = ".test-inflight.json";
const INFLIGHT_ENV = "WFC_INFLIGHT_FILE";

// workflow-core#1115 guess: about 6x the longest test measured there
const STALL_MS = 300_000;
const STALL_ENV = "WFC_TEST_STALL_MS";

const stallMs = () => envNumber(STALL_ENV, STALL_MS, { allowZero: true });

/** @type {Pace} */
const UNPACED = { beat: () => undefined, spent: () => false };

/** @param {string} root */
const inflightPath = (root) =>
	process.env[INFLIGHT_ENV] || path.join(markersDir(root), INFLIGHT_FILE);

/** @type {Map<string, string>} */
const open = new Map();

/** @type {string[]} */
const finished = [];

/** @type {{ list: string[]|null }} */
const scheduled = { list: null };

/** @param {string} root */
function flush(root) {
	ignoreFailure(() => {
		const rows = [...open].map(([module, stage]) => ({ module, stage }));
		writeFileAtomic(
			inflightPath(root),
			`${JSON.stringify({ open: rows, finished, scheduled: scheduled.list })}\n`,
		);
	});
}

/** @param {string} root */
function begin(root) {
	open.clear();
	finished.length = 0;
	scheduled.list = null;
	flush(root);
}

/**
 * @param {string} root
 * @param {(string|undefined)[]} moduleIds
 */
function schedule(root, moduleIds) {
	scheduled.list = moduleIds.filter(
		/** @returns {m is string} */ (m) => typeof m === "string" && m !== "",
	);
	flush(root);
}

/**
 * @param {string} root
 * @param {string|undefined} moduleId
 * @param {string} stage
 */
function enter(root, moduleId, stage) {
	if (!moduleId) return;
	open.set(moduleId, stage);
	flush(root);
}

/**
 * @param {string} root
 * @param {string|undefined} moduleId
 */
function leave(root, moduleId) {
	if (!moduleId) return;
	open.delete(moduleId);
	finished.push(moduleId);
	flush(root);
}

/**
 * workflow-core#7658
 * @param {string} root
 * @param {string} stage
 */
function tearingDown(root, stage) {
	const file = inflightPath(root);
	if (!process.env[INFLIGHT_ENV]) return clearFile(file);
	ignoreFailure(() =>
		writeFileAtomic(
			file,
			`${JSON.stringify({ ...readRecord(file), open: [], teardown: stage })}\n`,
		),
	);
}

/** @param {string} root */
function beat(root) {
	ignoreFailure(() => {
		const now = new Date();
		fs.utimesSync(inflightPath(root), now, now);
	});
}

/** @param {string} file */
function lastBeat(file) {
	try {
		return fs.statSync(file).mtimeMs;
	} catch {
		return 0;
	}
}

/**
 * @param {string} root
 * @returns {{ module: string, stage: string }[]}
 */
function read(root) {
	return readRecord(inflightPath(root)).open;
}

/**
 * @param {unknown} value
 * @returns {value is InflightRecord["open"][number]}
 */
function isOpenEntry(value) {
	const entry = asObject(value);
	return (
		typeof entry?.module === "string" &&
		entry.module !== "" &&
		typeof entry.stage === "string"
	);
}

/**
 * @param {string} file
 * @returns {InflightRecord}
 */
function readRecord(file) {
	try {
		const record = asObject(JSON.parse(fs.readFileSync(file, "utf8")));
		const recordOpen = record?.open;
		const recordScheduled = record?.scheduled;
		return {
			open: Array.isArray(recordOpen) ? recordOpen.filter(isOpenEntry) : [],
			finished: stringMembers(record?.finished),
			scheduled: Array.isArray(recordScheduled)
				? stringMembers(recordScheduled)
				: null,
			teardown: typeof record?.teardown === "string" ? record.teardown : null,
		};
	} catch {
		return { open: [], finished: [], scheduled: null, teardown: null };
	}
}

/** @param {string} file */
function clearFile(file) {
	ignoreFailure(() => fs.rmSync(file, { force: true }));
}

module.exports = {
	INFLIGHT_ENV,
	STALL_ENV,
	UNPACED,
	beat,
	begin,
	clearFile,
	enter,
	lastBeat,
	leave,
	read,
	readRecord,
	schedule,
	stallMs,
	tearingDown,
};
