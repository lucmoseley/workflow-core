const fs = require("node:fs");
const path = require("node:path");
const { logError } = require("./arbiter-core");
const { failureReason, now } = require("./check");
const { dataOrThrow, readText } = require("./file-read.js");
const { gitCommonDirOrThrow } = require("./git.js");
const { hostRoot } = require("./host-root");
const { pidLock } = require("./pid-lock.js");
const { stripNodeExt } = require("./test-kind.mts");
const { writeFd } = require("./write-fd.js");

const DAY_MS = 24 * 3_600_000;

/**
 * @param {string} file
 * @returns {number | null}
 */
function readStampedAt(file) {
	const text = dataOrThrow(readText(file));
	if (text === null) return null;
	const t = Date.parse(text.trim());
	return Number.isNaN(t) ? null : t;
}

/**
 * @template T
 * @param {{ stamp: string, lock: string, script: string, nowMs: number,
 *   everyMs: number }} gate
 * @param {() => T} read
 * @returns {{ ran: true, value: T }
 *   | { ran: false, why: "recent", last: number }
 *   | { ran: false, why: "locked" | "just-read" }}
 */
function periodicReading(gate, read) {
	const recent = () => {
		const last = readStampedAt(gate.stamp);
		return last !== null && gate.nowMs - last < gate.everyMs ? last : null;
	};
	const last = recent();
	if (last !== null) return { ran: false, why: "recent", last };
	const lock = pidLock(gate.lock, gate.script);
	if (!lock.acquire()) return { ran: false, why: "locked" };
	try {
		if (recent() !== null) return { ran: false, why: "just-read" };
		fs.writeFileSync(gate.stamp, new Date(gate.nowMs).toISOString());
		return { ran: true, value: read() };
	} finally {
		lock.release();
	}
}

/**
 * @param {{ why: "recent", last: number } | { why: "locked" | "just-read" }} skipped
 * @param {string} every
 */
function buildSkipLine(skipped, every) {
	if (skipped.why === "recent")
		return `Read at ${new Date(skipped.last).toISOString().slice(0, 16).replace("T", " ")} UTC, under ${every} ago; nothing read.`;
	return skipped.why === "locked"
		? "Another run is reading; nothing read."
		: "Another run read just now; nothing read.";
}

/**
 * @param {{ script: string, stamp: string, read: (nowMs: number) => string,
 *   everyMs: number, everyText: string }} reading
 */
function runPeriodicReading({ script, stamp, read, everyMs, everyText }) {
	const where = stripNodeExt(path.basename(script));
	const lock = `${stamp}.lock`;
	try {
		const nowMs = now();
		const dir = gitCommonDirOrThrow(hostRoot());
		const gate = periodicReading(
			{
				stamp: path.join(dir, stamp),
				lock: path.join(dir, lock),
				script: path.basename(script),
				nowMs,
				everyMs,
			},
			() => read(nowMs),
		);
		writeFd(1, `${gate.ran ? gate.value : buildSkipLine(gate, everyText)}\n`);
	} catch (e) {
		logError(where, e);
		writeFd(
			2,
			`FAILED OPEN: ${failureReason(e)} — recorded in the guard-error log; the next reading, ${everyText} or more on, retries.\n`,
		);
	}
}

/**
 * @param {{ script: string, stamp: string, read: (nowMs: number) => string }} reading
 */
const runDailyReading = (reading) =>
	runPeriodicReading({ ...reading, everyMs: DAY_MS, everyText: "a day" });

module.exports = {
	periodicReading,
	buildSkipLine,
	runPeriodicReading,
	runDailyReading,
};
