const fs = require("node:fs");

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
	} catch {
		return "other";
	}
}

module.exports = { pathKind };
