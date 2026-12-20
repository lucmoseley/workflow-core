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

module.exports = {
	configDir,
	configDirFrom,
	configJson,
	configJsonFrom,
	seatConfigJsons,
	seatConfigJsonsNewestFirst,
	seatDir,
};
