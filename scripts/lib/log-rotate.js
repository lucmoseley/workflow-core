const nodeFs = require("node:fs");
const { caught } = require("./caught.js");

// measured 105 MB read peaked at 710 MB resident, lucmoseley/mantahostels#181
const DEFAULT_ROTATE_AT = 8 * 1024 * 1024;

function rotateAt() {
	const override = Number(process.env.WFC_ROTATE_AT);
	return Number.isFinite(override) && override > 0
		? override
		: DEFAULT_ROTATE_AT;
}

/**
 * @typedef {{ statSync: (p: string) => { size: number },
 *   renameSync: (from: string, to: string) => void }} RotateFs
 */

/** @param {string} logPath */
const olderGeneration = (logPath) => `${logPath}.1`;

/** @param {string} logPath @returns {string[]} */
const generations = (logPath) => [olderGeneration(logPath), logPath];

/**
 * @param {string} what
 * @param {unknown} e
 * @param {string} cost
 */
function buildUnboundedWarning(what, e, cost) {
	const err = caught(e);
	if (err.code === "ENOENT") return null;
	return `${what} (${err.code || err.message})${cost ? ` — ${cost}, and` : ", so"} nothing is bounding its growth`;
}

/**
 * @param {string} logPath
 * @param {number} readSize
 * @param {{ fs?: RotateFs, limit?: number, cost: string }} options
 */
function rotateLog(
	logPath,
	readSize,
	{ fs = nodeFs, limit = rotateAt(), cost },
) {
	if (readSize <= limit) return null;
	try {
		if (fs.statSync(logPath).size !== readSize) return null;
		fs.renameSync(logPath, olderGeneration(logPath));
		return null;
	} catch (e) {
		return buildUnboundedWarning(
			`${logPath} is ${readSize} bytes and could not be rotated`,
			e,
			cost,
		);
	}
}

/**
 * @param {string} logPath
 * @param {{ fs?: RotateFs, limit?: number }} [options]
 */
function rotateOversized(logPath, options = {}) {
	const { fs = nodeFs } = options;
	let size;
	try {
		size = fs.statSync(logPath).size;
	} catch (e) {
		return buildUnboundedWarning(
			`${logPath} could not be sized for rotation`,
			e,
			"",
		);
	}
	return rotateLog(logPath, size, { ...options, cost: "" });
}

module.exports = { rotateLog, rotateOversized, generations };
