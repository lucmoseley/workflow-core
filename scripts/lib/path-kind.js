const fs = require("node:fs");
const { caught } = require("./caught.js");

/**
 * @param {string} abs
 * @param {(p: string, opts: {throwIfNoEntry: false}) => fs.Stats|undefined} [stat]
 * @returns {"file"|"dir"|"absent"|"other"}
 */
function pathKind(abs, stat = fs.statSync) {
	try {
		const st = stat(abs, { throwIfNoEntry: false });
		if (st === undefined) return "absent";
		if (st.isFile()) return "file";
		return st.isDirectory() ? "dir" : "other";
	} catch (e) {
		const code = caught(e).code;
		return code === "ENOENT" || code === "ENOTDIR" ? "absent" : "other";
	}
}

module.exports = { pathKind };
