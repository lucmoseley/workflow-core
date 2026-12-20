const fs = require("node:fs");
const path = require("node:path");
const { readText } = require("./file-read.js");
const { procRoot } = require("./proc-root.mts");

// https://man7.org/linux/man-pages/man2/open.2.html
const ACCESS_MODE = 3;

/** @param {string} dir @returns {string[] | null} */
function names(dir) {
	try {
		return fs.readdirSync(dir);
	} catch {
		return null;
	}
}

/** @param {string} link */
function target(link) {
	try {
		return fs.readlinkSync(link);
	} catch {
		return null;
	}
}

/** @param {string} info */
function opensForWriting(info) {
	const got = readText(info);
	const flags =
		got.state === "read" ? /^flags:\s*([0-7]+)$/m.exec(got.data)?.[1] : null;
	return flags ? (Number.parseInt(flags, 8) & ACCESS_MODE) !== 0 : false;
}

/**
 * @param {string} file
 * @param {string} [proc]
 * @returns {number[] | null}
 */
function readWriters(file, proc = procRoot()) {
	const pids = names(proc)?.filter((name) => /^\d+$/.test(name));
	if (!pids?.length) return null;
	return pids
		.filter((pid) =>
			(names(path.join(proc, pid, "fd")) ?? []).some(
				(fd) =>
					target(path.join(proc, pid, "fd", fd)) === file &&
					opensForWriting(path.join(proc, pid, "fdinfo", fd)),
			),
		)
		.map(Number);
}

module.exports = { readWriters };
