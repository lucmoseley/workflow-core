const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { readCurrentBootId, holderAlive } = require("./arbiter-proc.js");
const { caught } = require("./caught.js");
const { dataOrThrow, readText } = require("./file-read.js");
const { endGroup, isGroupAlive } = require("./grouped-child.js");
const { readJsonl } = require("./jsonl.js");
const { refillPath } = require("./refill-dir.js");
const {
	asObject,
	isOptionalString,
	isStringOrNull,
} = require("./json-shape.mts");

// guess, workflow-core#2607
const STOP_GRACE_MS = 10_000;
const JOB_ID_BYTES = 4;
const JOB_ID = /^[0-9a-f]{8}$/;
const CREDIT_REFUSAL = /credit balance is too low|billing_error/i;

/**
 * @typedef {object} RunRecord
 * @property {string} jobId
 * @property {string} sessionId
 * @property {number} pid
 * @property {string|null} procStart
 * @property {string|null} bootId
 * @property {number} pgid
 * @property {string} seat
 * @property {string} keyVar
 * @property {string} cwd
 * @property {string|undefined} prompt
 * @property {string} log
 * @property {string} stderr
 * @property {number} launchedAt
 * @property {true} [founderReply]
 * @typedef {{id: string, sessionId: string, pid: number, cwd: string,
 *   startedAt: number, state: "working", kind: "headless", seat: string,
 *   founderReply?: true}} HeadlessAgent
 * @typedef {object} EndResult
 * @property {"running"|"success"|"error"|"key-exhausted"|"budget-spent"|"killed"} outcome
 * @property {number|null} costUsd
 * @property {string} sessionId
 */

const storeDir = () => refillPath(".headless-runs");

class RunRecordRefusedError extends Error {
	/**
	 * @param {string} message
	 * @param {{file: string} & ErrorOptions} options
	 */
	constructor(message, { file, ...options }) {
		super(message, options);
		this.name = "RunRecordRefusedError";
		this.file = file;
	}
}

/**
 * @returns {{jobId: string, dir: string}}
 */
function freshRunDir() {
	fs.mkdirSync(storeDir(), { recursive: true });
	while (true) {
		const jobId = crypto.randomBytes(JOB_ID_BYTES).toString("hex");
		const dir = path.join(storeDir(), jobId);
		try {
			fs.mkdirSync(dir);
			return { jobId, dir };
		} catch (err) {
			if (caught(err).code !== "EEXIST") throw err;
		}
	}
}

/**
 * workflow-core#6123
 * @returns {{runs: RunRecord[], skipped: string[]}}
 */
function readStore() {
	let names;
	try {
		names = fs.readdirSync(storeDir());
	} catch (err) {
		if (caught(err).code === "ENOENT") return { runs: [], skipped: [] };
		throw err;
	}
	/** @type {RunRecord[]} */
	const runs = [];
	/** @type {string[]} */
	const skipped = [];
	for (const name of names) {
		const read = readRawRun(name);
		if (read === null) continue;
		if (isRunRecord(read.run)) runs.push(read.run);
		else if (hasProvablyEnded(read.run)) skipped.push(notARecord(read.file));
		else
			throw new RunRecordRefusedError(
				`${notARecord(read.file)}, and may be running`,
				{ file: read.file },
			);
	}
	return { runs, skipped };
}

/** @returns {RunRecord[]} */
const readStoredRuns = () => readStore().runs;

/** @param {string} file */
const notARecord = (file) => `${file} is not a headless run record`;

/** @param {unknown} v */
function hasProvablyEnded(v) {
	const o = asObject(v);
	if (o === null || typeof o.pid !== "number") return false;
	if (typeof o.procStart !== "string" || !isStringOrNull(o.bootId))
		return false;
	return !holderAlive({ pid: o.pid, procStart: o.procStart, bootId: o.bootId });
}

/** @param {RunRecord} r */
const isLive = (r) =>
	holderAlive({ pid: r.pid, procStart: r.procStart, bootId: r.bootId });

/**
 * @returns {HeadlessAgent[]}
 */
function readLiveAgents() {
	return readStoredRuns()
		.filter(isLive)
		.map((r) => ({
			id: r.jobId,
			sessionId: r.sessionId,
			pid: r.pid,
			cwd: r.cwd,
			startedAt: r.launchedAt,
			state: "working",
			kind: "headless",
			seat: r.seat,
			...(r.founderReply ? { founderReply: true } : {}),
		}));
}

/**
 * @param {string} jobId
 * @returns {RunRecord|null}
 */
function readRun(jobId) {
	const read = readRawRun(jobId);
	if (read === null) return null;
	if (!isRunRecord(read.run))
		throw new RunRecordRefusedError(notARecord(read.file), {
			file: read.file,
		});
	return read.run;
}

/**
 * @param {string} jobId
 * @returns {{file: string, run: unknown}|null}
 */
function readRawRun(jobId) {
	if (!JOB_ID.test(jobId)) return null;
	const file = path.join(storeDir(), jobId, "run.json");
	const text = dataOrThrow(readText(file));
	if (text === null) return null;
	try {
		return { file, run: JSON.parse(text) };
	} catch (err) {
		throw new RunRecordRefusedError(`${file} is not JSON`, {
			file,
			cause: err,
		});
	}
}

/**
 * @param {unknown} v
 * @returns {v is RunRecord}
 */
function isRunRecord(v) {
	const o = asObject(v);
	return (
		o !== null &&
		["jobId", "sessionId", "seat", "keyVar", "cwd", "log", "stderr"].every(
			(k) => typeof o[k] === "string",
		) &&
		["pid", "pgid", "launchedAt"].every((k) => typeof o[k] === "number") &&
		isStringOrNull(o.procStart) &&
		isStringOrNull(o.bootId) &&
		isOptionalString(o.prompt) &&
		(o.founderReply === undefined || o.founderReply === true)
	);
}

/**
 * @param {string} jobId
 * @param {{graceMs?: number}} [opts]
 * @returns {"unknown"|"not running"|"stopped"|"killed"}
 */
function stop(jobId, { graceMs = STOP_GRACE_MS } = {}) {
	const run = readRun(jobId);
	if (!run) return "unknown";
	const groupLeft =
		run.bootId === readCurrentBootId() && isGroupAlive(run.pgid);
	if (!isLive(run) && !groupLeft) return "not running";
	const { killed, unkilled } = endGroup(run.pgid, graceMs);
	if (unkilled) throw new Error(`group ${run.pgid} still runs: ${unkilled}`);
	return killed ? "killed" : "stopped";
}

/**
 * @param {RunRecord} run
 * @returns {EndResult}
 */
function readEndResult(run) {
	let rows;
	try {
		rows = readJsonl(run.log)?.rows ?? [];
	} catch (e) {
		throw new Error(`its log ${run.log}: ${caught(e).message}`, { cause: e });
	}
	const results = rows.filter((e) => e.type === "result");
	const last = results.reduce(
		(a, e) =>
			a === null || Number(e.result_index ?? 0) >= Number(a.result_index ?? 0)
				? e
				: a,
		/** @type {Record<string, unknown>|null} */ (null),
	);
	const costUsd =
		typeof last?.total_cost_usd === "number" ? last.total_cost_usd : null;
	const base = { costUsd, sessionId: run.sessionId };
	if (isLive(run)) return { outcome: "running", ...base };
	const err = readText(run.stderr);
	if (err.state === "unreadable")
		throw new Error(`its stderr ${run.stderr}: ${err.message}`, {
			cause: err.error,
		});
	const stderr = err.state === "read" ? err.data : "";
	const failed = last?.is_error
		? `${last.result ?? ""} ${last.error ?? ""}`
		: "";
	if (CREDIT_REFUSAL.test(`${failed} ${stderr}`))
		return { outcome: "key-exhausted", ...base };
	if (!last) return { outcome: "killed", ...base };
	if (last.subtype === "error_max_budget_usd")
		return { outcome: "budget-spent", ...base };
	return { outcome: last.is_error ? "error" : "success", ...base };
}

const JOB_STATE_OF = /** @type {const} */ ({
	running: "working",
	success: "done",
});

/**
 * @param {string} jobId
 * @returns {{state: string, sessionId: string, cwd: string,
 *   detail?: string}|null}
 */
function readRunAsJob(jobId) {
	const run = readRun(jobId);
	if (!run) return null;
	const { outcome } = readEndResult(run);
	const base = { sessionId: run.sessionId, cwd: run.cwd };
	if (outcome === "running" || outcome === "success")
		return { state: JOB_STATE_OF[outcome], ...base };
	return {
		state: "failed",
		detail: `its headless run ended ${outcome}`,
		...base,
	};
}

/**
 * @param {string} sessionId
 * @param {number} since
 * @returns {{jobId: string, sessionId: string}|null}
 */
function findRunSince(sessionId, since) {
	const found = readStoredRuns()
		.filter((r) => r.sessionId === sessionId && r.launchedAt >= since)
		.sort((a, b) => a.launchedAt - b.launchedAt)
		.at(-1);
	return found ? { jobId: found.jobId, sessionId: found.sessionId } : null;
}

module.exports = {
	CREDIT_REFUSAL,
	RunRecordRefusedError,
	readEndResult,
	findRunSince,
	freshRunDir,
	readLiveAgents,
	readRunAsJob,
	readStore,
	readStoredRuns,
	readRun,
	stop,
};
