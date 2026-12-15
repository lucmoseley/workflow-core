const path = require("node:path");
const { logError } = require("./arbiter-core");
const { failureReason, now } = require("./check");
const { gitCommonDirOrThrow } = require("./git.js");
const { hostRoot } = require("./host-root");
const { buildSkipLine, periodicReading } = require("./periodic-reading");
const { stripNodeExt } = require("./test-kind.mts");
const { writeFd } = require("./write-fd.js");

const DAY_MS = 24 * 3_600_000;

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

module.exports = { runDailyReading, runPeriodicReading };
