const crypto = require("node:crypto");
const fs = require("node:fs");
const { writeFileAtomic } = require("./atomic-write.js");

const TIMINGS_ENV = "WFC_RUN_TIMINGS_FILE";

// workflow-core#2770 guess
const SLOWEST_KEPT = 10;

/** @typedef {{ file: string, seconds: number }} SlowFile */

const RAN = new Set(["passed", "failed"]);

// guess, workflow-core#6410
const CASE_ID_HEX = 12;

/**
 * @param {Iterable<{ titles: readonly string[], state: string }>} cases
 * @returns {string[]}
 */
function notRunIds(cases) {
	const ids = new Set();
	for (const { titles, state } of cases)
		if (!RAN.has(state))
			ids.add(
				crypto
					.createHash("sha256")
					.update(JSON.stringify(titles))
					.digest("hex")
					.slice(0, CASE_ID_HEX),
			);
	return [...ids].sort();
}

/** @param {{ write: (s: string) => unknown }} [err] */
function createTimings(err = process.stderr) {
	/** @type {Map<string, number>} */
	const queued = new Map();
	/** @type {Map<string, number>} */
	const seconds = new Map();
	/** @type {Map<string, string[]>} */
	const notRun = new Map();
	return {
		/**
		 * @param {string|undefined} moduleId
		 * @param {number} atMs
		 */
		start(moduleId, atMs) {
			if (moduleId) queued.set(moduleId, atMs);
		},
		/**
		 * @param {string|undefined} moduleId
		 * @param {number} atMs
		 * @param {string[]} notRunCases
		 */
		end(moduleId, atMs, notRunCases) {
			const from = moduleId ? queued.get(moduleId) : undefined;
			if (!moduleId || from === undefined) return;
			queued.delete(moduleId);
			seconds.set(moduleId, (atMs - from) / 1000);
			notRun.set(moduleId, notRunCases);
		},
		/** @returns {SlowFile[]} */
		slowest() {
			return [...seconds]
				.sort((a, b) => b[1] - a[1])
				.slice(0, SLOWEST_KEPT)
				.map(([file, s]) => ({ file, seconds: s }));
		},
		/** @param {string|undefined} file */
		save(file) {
			if (!file) return;
			try {
				writeFileAtomic(
					file,
					`${JSON.stringify({
						seconds: Object.fromEntries(seconds),
						notRun: Object.fromEntries(notRun),
					})}\n`,
				);
			} catch (error) {
				err.write(
					`run-cost timings not written to ${file} (${String(error)}) — this run prints no run-cost report\n`,
				);
			}
		},
	};
}

/**
 * @param {string} file
 * @param {{ write: (s: string) => unknown }} [err]
 */
function clear(file, err = process.stderr) {
	try {
		fs.rmSync(file, { force: true });
	} catch (error) {
		err.write(
			`run-cost timings at ${file} not removed (${String(error)}) — a later run's report may read them\n`,
		);
	}
}

module.exports = { TIMINGS_ENV, clear, createTimings, notRunIds };
