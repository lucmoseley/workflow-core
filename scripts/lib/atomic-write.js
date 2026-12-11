const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { caught, ignoreFailure } = require("./caught.js");
const { escapeRe, requiredGroup } = require("./regex-group.mts");

const ASIDE_TAIL = /\.(\d+)\.[0-9a-f]{8}\.tmp$/;
const ANY_ASIDE = new RegExp(`^\\..*${ASIDE_TAIL.source}`);

/**
 * @typedef {Pick<typeof fs, "mkdirSync" | "writeFileSync" | "chmodSync" | "renameSync" | "rmSync" | "statSync">} AtomicFs
 */

/**
 * @typedef {object} AtomicWriteOptions
 * @property {boolean} [mkdir]
 * @property {number} [mode]
 * @property {(aside: string) => void} [beforeRename]
 * @property {AtomicFs} [fs]
 */

/**
 * @param {string} file
 * @param {number | string} pid
 * @param {string} tag
 * @returns {string}
 */
function asidePath(file, pid, tag) {
	return path.join(
		path.dirname(file),
		`.${path.basename(file)}.${pid}.${tag}.tmp`,
	);
}

/**
 * @param {string} base
 * @param {string} name
 * @returns {number | null}
 */
function asidePid(base, name) {
	const escaped = escapeRe(base);
	const m = name.match(new RegExp(`^\\.${escaped}${ASIDE_TAIL.source}`));
	return m ? Number(m[1]) : null;
}

/** @param {string} name */
const isAside = (name) => ANY_ASIDE.test(name);

/** @param {string} file */
const newAside = (file) =>
	asidePath(file, process.pid, crypto.randomBytes(4).toString("hex"));

/**
 * @param {string} file
 * @param {(fd: number) => void} write
 */
function writeStreamAtomic(file, write) {
	const aside = newAside(file);
	try {
		const fd = fs.openSync(aside, "wx");
		try {
			const prior = statMode(fs, file);
			if (prior !== null) fs.fchmodSync(fd, prior);
			write(fd);
		} finally {
			fs.closeSync(fd);
		}
		fs.renameSync(aside, file);
	} catch (e) {
		ignoreFailure(() => fs.rmSync(aside, { force: true }));
		throw e;
	}
}

/**
 * @param {Pick<typeof fs, "statSync">} io
 * @param {string} file
 * @returns {number | null}
 */
function statMode(io, file) {
	try {
		return io.statSync(file).mode & 0o7777;
	} catch {
		return null;
	}
}

/**
 * @param {string} file
 * @param {string | Buffer} data
 * @param {AtomicWriteOptions} [options]
 */
function writeFileAtomic(file, data, options = {}) {
	const io = options.fs ?? fs;
	if (options.mkdir) io.mkdirSync(path.dirname(file), { recursive: true });
	const aside = newAside(file);
	try {
		const mode = options.mode ?? statMode(io, file);
		io.writeFileSync(aside, data, { flag: "wx", mode: options.mode });
		if (mode !== null) io.chmodSync(aside, mode);
		options.beforeRename?.(aside);
		io.renameSync(aside, file);
	} catch (e) {
		ignoreFailure(() => io.rmSync(aside, { force: true }));
		throw e;
	}
}

/**
 * @param {string} file
 * @param {string | Buffer} data
 */
function createFileExclusive(file, data) {
	const aside = newAside(file);
	try {
		fs.writeFileSync(aside, data, { flag: "wx" });
		fs.linkSync(aside, file);
	} finally {
		ignoreFailure(() => fs.rmSync(aside, { force: true }));
	}
}

/**
 * @typedef {{kind: "unreadable", dir: string} | {kind: "swept", stuck: string[]}} AsideSweep
 */

/**
 * @param {string} dir
 * @param {(pid: number) => boolean} pidAlive
 * @returns {AsideSweep}
 */
function sweepDeadAsides(dir, pidAlive) {
	let names;
	try {
		names = fs.readdirSync(dir);
	} catch (error) {
		return caught(error).code === "ENOENT"
			? { kind: "swept", stuck: [] }
			: { kind: "unreadable", dir };
	}
	/** @type {string[]} */
	const stuck = [];
	for (const name of names) {
		const m = ANY_ASIDE.exec(name);
		if (!m || pidAlive(Number(requiredGroup(m, 1, ANY_ASIDE)))) continue;
		const file = path.join(dir, name);
		try {
			if (fs.lstatSync(file).isFile()) fs.rmSync(file);
		} catch (error) {
			if (caught(error).code !== "ENOENT") stuck.push(file);
		}
	}
	return { kind: "swept", stuck };
}

module.exports = {
	asidePid,
	createFileExclusive,
	isAside,
	newAside,
	sweepDeadAsides,
	writeFileAtomic,
	writeStreamAtomic,
};
