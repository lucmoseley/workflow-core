const fs = require("node:fs");
const { REAL_PROC } = require("./proc-root.mts");
const { parentInFields, readStatFields } = require("./proc-stat.js");

/** @returns {string[] | null} */
function readChildPids() {
	let entries;
	try {
		entries = fs.readdirSync(REAL_PROC);
	} catch {
		return null;
	}
	return entries.filter(
		(e) =>
			/^\d+$/.test(e) &&
			parentInFields(readStatFields(e, REAL_PROC)) === process.pid,
	);
}

module.exports = { readChildPids };
