const path = require("node:path");
const { caught } = require("./caught.js");
const { readText } = require("./file-read.js");
const { asObject } = require("./json-shape.mts");

/**
 * @param {NodeJS.ProcessEnv} env
 * @returns {string | null}
 */
const readJobDir = (env) => env.CLAUDE_JOB_DIR || null;

/** @param {NodeJS.ProcessEnv} env */
const isBackgroundJob = (env) => readJobDir(env) !== null;

/** @param {string} seat */
const jobStorePath = (seat) => path.join(seat, "jobs");

/**
 * @param {string} seat
 * @param {string} jobId
 */
const jobDirPath = (seat, jobId) => path.join(jobStorePath(seat), jobId);

/**
 * @param {string} jobDir
 */
const jobStateIn = (jobDir) => path.join(jobDir, "state.json");

/**
 * @param {string} seat
 * @param {string} jobId
 */
const jobStatePath = (seat, jobId) => jobStateIn(jobDirPath(seat, jobId));

/** @typedef {{seat: string, jobId: string}} JobRef */

/**
 * @param {string|undefined} jobDir
 * @returns {JobRef|null}
 */
function parseJobDir(jobDir) {
	if (!jobDir) return null;
	const dir = path.resolve(jobDir);
	const store = path.dirname(dir);
	if (path.basename(store) !== "jobs") return null;
	return { seat: path.dirname(store), jobId: path.basename(dir) };
}

/**
 * @param {NodeJS.ProcessEnv} env
 * @returns {JobRef|null}
 */
function readJobRef(env) {
	const jobDir = readJobDir(env);
	return jobDir === null ? null : parseJobDir(jobDir);
}

/**
 * @param {string} seat
 */
const rosterPath = (seat) => path.join(seat, "daemon", "roster.json");

// measured 8-character jobs/<id> names, workflow-core#2954
const SHORT_ID_LENGTH = 8;

/** @param {string} sessionId */
const shortJobId = (sessionId) => sessionId.slice(0, SHORT_ID_LENGTH);

// workflow-core#4704
const ABSENT = new Set(["ENOENT", "ENOTDIR"]);

/** @param {unknown} err */
const isAbsentFault = (err) => ABSENT.has(caught(err).code ?? "");

/**
 * @param {string} jobDir
 * @returns {{state: "absent"} | {state: "read", data: unknown}
 *   | {state: "unreadable", error: unknown, message: string}}
 */
function readJobRecordAt(jobDir) {
	const r = readText(jobStateIn(jobDir));
	if (r.state === "absent") return r;
	if (r.state === "unreadable")
		return isAbsentFault(r.error) ? { state: "absent" } : r;
	try {
		/** @type {unknown} */
		const data = JSON.parse(r.data);
		return { state: "read", data };
	} catch {
		return { state: "read", data: null };
	}
}

/**
 * @param {string} jobDir
 * @returns {unknown}
 */
function readJobRecordIn(jobDir) {
	const r = readJobRecordAt(jobDir);
	if (r.state === "unreadable") throw r.error;
	return r.state === "read" ? r.data : null;
}

/**
 * @param {string} seat
 * @param {string} jobId
 * @returns {unknown}
 */
const readJobRecord = (seat, jobId) => readJobRecordIn(jobDirPath(seat, jobId));

/**
 * @param {string} seat
 * @param {string} jobId
 * @returns {string|null}
 */
function readJobCwd(seat, jobId) {
	const cwd = asObject(readJobRecord(seat, jobId))?.cwd;
	return typeof cwd === "string" ? cwd : null;
}

module.exports = {
	isBackgroundJob,
	jobDirPath,
	parseJobDir,
	readJobDir,
	readJobRef,
	jobStatePath,
	isAbsentFault,
	jobStorePath,
	readJobCwd,
	readJobRecord,
	readJobRecordAt,
	readJobRecordIn,
	rosterPath,
	SHORT_ID_LENGTH,
	shortJobId,
};
