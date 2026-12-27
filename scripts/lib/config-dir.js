const os = require("node:os");
const path = require("node:path");
const fs = require("node:fs");
const { realKey } = require("./deref.js");
const { expandHome } = require("./home-path.js");

/** @typedef {string|null|undefined} ConfigDirValue */

/**
 * workflow-core#7387
 * @param {ConfigDirValue} value
 * @param {string} [home]
 * @returns {string}
 */
function configDirFrom(value, home = os.homedir()) {
	return value || path.join(home, ".claude");
}

/**
 * @param {string} p
 * @param {string} home
 */
function seatDir(p, home) {
	return path.resolve(expandHome(p, home) ?? p);
}

function configDir() {
	return configDirFrom(process.env.CLAUDE_CONFIG_DIR);
}

/**
 * workflow-core#7553
 * @param {ConfigDirValue} value
 * @param {string} [home]
 * @returns {string}
 */
function configJsonFrom(value, home = os.homedir()) {
	return path.join(value || home, ".claude.json");
}

/**
 * workflow-core#7717
 * @param {ConfigDirValue} value
 * @param {string} [home]
 * @returns {string[]}
 */
function seatConfigJsons(value, home = os.homedir()) {
	const fallback = configDirFrom(null, home);
	if (value && realKey(value) !== realKey(fallback))
		return [configJsonFrom(value, home)];
	return [configJsonFrom(null, home), configJsonFrom(fallback, home)];
}

/**
 * @param {ConfigDirValue} value
 * @param {string} [home]
 * @returns {string[]}
 */
function seatConfigJsonsNewestFirst(value, home = os.homedir()) {
	const mtime = (/** @type {string} */ f) =>
		fs.statSync(f, { throwIfNoEntry: false })?.mtimeMs ?? -1;
	return seatConfigJsons(value, home).sort((a, b) => mtime(b) - mtime(a));
}

function configJson() {
	return configJsonFrom(process.env.CLAUDE_CONFIG_DIR);
}

/** @type {readonly [string, string, string]} */
const DEFAULT_CONFIG_DIR_NAMES = [".claude", ".claude2", ".claude3"];

/** @returns {[string, string, string]} */
function seatCandidates() {
	const parent = path.dirname(configDir());
	const [a, b, c] = DEFAULT_CONFIG_DIR_NAMES;
	return [
		process.env.WFC_CLAUDE_CONFIG_A || path.join(parent, a),
		process.env.WFC_CLAUDE_CONFIG_B || path.join(parent, b),
		process.env.WFC_CLAUDE_CONFIG_C || path.join(parent, c),
	];
}

/** @param {string} dir */
const isSeat = (dir) =>
	seatCandidates().some((s) => realKey(s) === realKey(dir));

function storeConfigDir() {
	const dir = configDir();
	return isSeat(dir) ? seatCandidates()[0] : dir;
}

module.exports = {
	configDir,
	configDirFrom,
	configJson,
	configJsonFrom,
	seatConfigJsons,
	seatConfigJsonsNewestFirst,
	seatCandidates,
	seatDir,
	storeConfigDir,
};
