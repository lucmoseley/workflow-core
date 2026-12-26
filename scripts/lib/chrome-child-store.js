const fs = require("node:fs");
const { UUID, UUID_SOURCE } = require("./session-uuid.js");
const path = require("node:path");
const { readProcStartOf, pidAlive } = require("./arbiter-proc.js");
const { storeConfigDir } = require("./config-dir.js");
const { writeFileAtomic } = require("./atomic-write.js");
const { caught } = require("./caught.js");
const { readJsonl } = require("./jsonl.js");
const { pidLock } = require("./pid-lock.js");
const { dataOrThrow, readJson, readText } = require("./file-read.js");
const { writeFd } = require("./write-fd.js");

// guess, workflow-core#5376
const HOLD_MS = 2 * 60 * 60 * 1000; // ruling:R7738-840 ruling:R7738-841
// guess, workflow-core#5368
const GIVE_UP_ATTEMPTS = 3;
const GIVE_UP_MS = 7 * 24 * 60 * 60 * 1000;
// guess, workflow-core#5386
const UNREAD_BACKOFF_MS = 60 * 60 * 1000;
// guess, workflow-core#5392
const FAILED_BACKOFF_MS = 6 * 60 * 60 * 1000;

/**
 * @typedef {import("./chrome-child.js").OpenTab} HeldTab
 * @typedef {{
 *   sessionId: string, seat: string,
 *   launcherPid: number, launcherStart: string | null,
 *   childPid: number | null, childStart: string | null,
 *   startedAt: string, attempts: number, lastAttemptAt?: string,
 *   lastReason?: string, tabs?: HeldTab[],
 *   seen?: import("./chrome-child.js").Page[], tabsShut?: boolean,
 *   shutAt?: string, heldSince?: string, heldTab?: HeldTab, groups?: string[],
 *   profile?: string | null, session?: string | null, tabWindows?: number[],
 * }} ChildRecord
 * @typedef {"held" | "open" | "shut" | "unknown" | "none"} TabState
 * @typedef {ChildRecord & {givenUpAt: string, reason: string}} GivenUpRecord
 * @typedef {"launcher" | "trap" | "done" | "sweep"} ClosedBy
 * @typedef {{sessionId: string, heldSince?: string, closedAt: string,
 *   by: ClosedBy}} ClosedLine
 */

const RECORD_FILE = new RegExp(`^${UUID_SOURCE}\\.json$`, "i");
const storeDir = () => path.join(storeConfigDir(), "chrome-children");
const givenUpDir = () => path.join(storeDir(), "given-up");
const closedLog = () => path.join(storeDir(), "closed.jsonl");
const firstLaunchFile = () => path.join(storeDir(), "first-launch");
const turnFile = () => path.join(storeDir(), "running.lock");
const lastSweepFile = () => path.join(storeDir(), "last-sweep");
const makeDir = (dir = storeDir()) =>
	fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
/** @param {string} id */
const recordFile = (id) => path.join(storeDir(), `${id}.json`);

/** @param {string} id */
function assertId(id) {
	if (!UUID.test(id)) throw new Error(`'${id}' is not a session id.`);
}

/** @param {ChildRecord} record */
function writeRecord(record) {
	assertId(record.sessionId);
	makeDir();
	if (!fs.existsSync(firstLaunchFile()))
		writeFileAtomic(firstLaunchFile(), `${record.startedAt}\n`);
	writeFileAtomic(
		recordFile(record.sessionId),
		`${JSON.stringify(record, null, "\t")}\n`,
	);
}

/**
 * @param {string} id
 * @returns {ChildRecord | null}
 */
function readRecord(id) {
	assertId(id);
	return /** @type {ChildRecord | null} */ (
		dataOrThrow(readJson(recordFile(id)))
	);
}

/** @param {string} file */
function readStamp(file) {
	const read = readText(file);
	if (read.state === "absent") return null;
	if (read.state === "unreadable") throw read.error;
	const text = read.data.trim();
	return Number.isNaN(Date.parse(text)) ? null : text;
}

function readFirstLaunch() {
	const stamp = readStamp(firstLaunchFile());
	return stamp === null ? null : Date.parse(stamp);
}

const readLastSweep = () => readStamp(lastSweepFile());

/** @param {Date} at */
function writeLastSweep(at) {
	makeDir();
	writeFileAtomic(lastSweepFile(), `${at.toISOString()}\n`);
}

/** @param {string} id */
function deleteRecord(id) {
	assertId(id);
	fs.rmSync(recordFile(id), { force: true });
}

/**
 * @param {string} dir
 * @param {RegExp} name
 * @returns {unknown[]}
 */
function readRecordsIn(dir, name) {
	let names;
	try {
		names = fs.readdirSync(dir);
	} catch (e) {
		if (caught(e).code === "ENOENT") return [];
		throw e;
	}
	return names
		.filter((n) => name.test(n))
		.sort()
		.flatMap((n) => {
			const file = path.join(dir, n);
			const got = readJson(file);
			if (got.state === "absent") return [];
			if (got.state === "read") return got.data === null ? [] : [got.data];
			if (!(got.error instanceof SyntaxError)) throw got.error;
			writeFd(
				2,
				`chrome-child-store: ${file} is not JSON, so no closer reads it (${got.message}).\n`,
			);
			return [];
		});
}

/** @returns {ChildRecord[]} */
const listRecords = () =>
	/** @type {ChildRecord[]} */ (readRecordsIn(storeDir(), RECORD_FILE));

/** @returns {GivenUpRecord[]} */
const listGivenUp = () =>
	/** @type {GivenUpRecord[]} */ (readRecordsIn(givenUpDir(), RECORD_FILE));

/**
 * @param {ChildRecord} record
 * @param {string} reason
 * @param {Date} at
 * @returns {GivenUpRecord}
 */
function giveUp(record, reason, at) {
	const gone = { ...record, givenUpAt: at.toISOString(), reason };
	makeDir(givenUpDir());
	writeFileAtomic(
		path.join(givenUpDir(), `${record.sessionId}.json`),
		`${JSON.stringify(gone, null, "\t")}\n`,
	);
	deleteRecord(record.sessionId);
	return gone;
}

/**
 * @param {string} id
 * @returns {ChildRecord | null}
 */
function reviveGivenUp(id) {
	const gone = listGivenUp().find((r) => r.sessionId === id);
	if (!gone) return null;
	const { givenUpAt, reason, ...record } = gone;
	writeRecord({ ...record, attempts: 0 });
	fs.rmSync(path.join(givenUpDir(), `${id}.json`), { force: true });
	return readRecord(id);
}

/** @param {ClosedLine} line */
function appendClosed(line) {
	makeDir();
	fs.appendFileSync(closedLog(), `${JSON.stringify(line)}\n`);
}

/** @returns {ClosedLine[]} */
function readClosedLog() {
	return /** @type {ClosedLine[]} */ (
		/** @type {unknown} */ (readJsonl(closedLog())?.rows ?? [])
	);
}

function readLastCloses() {
	return new Map(
		readClosedLog().map((c) => [c.sessionId, Date.parse(c.closedAt)]),
	);
}

/** @param {string} id */
function recordLock(id) {
	assertId(id);
	makeDir();
	return pidLock(path.join(storeDir(), `${id}.lock`), "claude-child.js");
}

function chromeTurnLock() {
	makeDir();
	return pidLock(turnFile(), "claude-child.js"); // ruling:R8541-1
}

/**
 * @param {number | null} pid
 * @param {string | null} start
 */
function isProcessLive(pid, start) {
	if (!pid || !start || !pidAlive(pid)) return false;
	return readProcStartOf(pid) === start;
}

/** @param {ChildRecord} record */
const isLauncherLive = ({ launcherPid, launcherStart }) =>
	isProcessLive(launcherPid, launcherStart);

/** @param {ChildRecord} record */
const isRunning = (record) =>
	isLauncherLive(record) || isProcessLive(record.childPid, record.childStart);

const findOrphan = () =>
	listRecords().find(
		(r) => !isLauncherLive(r) && isProcessLive(r.childPid, r.childStart),
	);

/**
 * @param {ChildRecord} record
 * @returns {TabState}
 */
function tabStateOf({ tabs, heldTab, seen = [], tabsShut }) {
	if (!heldTab && tabs?.length === 0 && seen.length > 0) return "none";
	if (tabsShut) return "shut";
	if (heldTab) return "held";
	return tabs && tabs.length > 0 ? "open" : "unknown";
}

/** @param {ChildRecord} record */
function shutTimeOf({ tabsShut, shutAt }) {
	if (!tabsShut) return null;
	return shutAt ? Date.parse(shutAt) : Number.POSITIVE_INFINITY;
}

/** @param {ChildRecord} record */
function clockStart(record) {
	return record.heldSince
		? Date.parse(record.heldSince) + HOLD_MS
		: Date.parse(record.startedAt);
}

/**
 * @param {ChildRecord} record
 * @param {number} now
 * @param {{launcherLive: boolean, locked: boolean}} state
 * @returns {string | null}
 */
function sweepSkip(record, now, { launcherLive, locked }) {
	if (launcherLive) return "its launcher still runs";
	if (locked) return "another closer holds it";
	if (record.heldSince && now < Date.parse(record.heldSince) + HOLD_MS)
		return "it is held for the founder";
	const last = record.lastAttemptAt
		? Date.parse(record.lastAttemptAt)
		: Number.NaN;
	if (record.lastReason === "unread") {
		if (now < last + UNREAD_BACKOFF_MS)
			return "Chrome could not be read within the hour";
	} else if (now < last + FAILED_BACKOFF_MS)
		return `its last close failed within ${FAILED_BACKOFF_MS / 3_600_000} h`;
	return null;
}

/**
 * @param {ChildRecord} record
 * @param {number} now
 */
const isSpent = (record, now) =>
	record.attempts >= GIVE_UP_ATTEMPTS || now - clockStart(record) >= GIVE_UP_MS;

module.exports = {
	GIVE_UP_MS,
	HOLD_MS,
	appendClosed,
	chromeTurnLock,
	deleteRecord,
	findOrphan,
	giveUp,
	isLauncherLive,
	isRunning,
	isSpent,
	listGivenUp,
	listRecords,
	isProcessLive,
	readClosedLog,
	readFirstLaunch,
	readLastCloses,
	readLastSweep,
	readRecord,
	readRecordsIn,
	recordLock,
	reviveGivenUp,
	shutTimeOf,
	storeDir,
	sweepSkip,
	tabStateOf,
	writeLastSweep,
	writeRecord,
};
