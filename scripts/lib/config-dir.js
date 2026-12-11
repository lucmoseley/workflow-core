const os = require("node:os");
const path = require("node:path");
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

function configJson() {
	return configJsonFrom(process.env.CLAUDE_CONFIG_DIR);
}

module.exports = {
	configDir,
	configDirFrom,
	configJson,
	configJsonFrom,
	seatDir,
};
