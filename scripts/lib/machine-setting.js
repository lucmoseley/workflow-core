const os = require("node:os");
const { readText } = require("./file-read.js");
const { machineMarkerPath } = require("./machine-marker.js");

/**
 * @param {string} name
 * @param {string} envVar
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {{text?: string, source?: string, problem?: string}}
 */
function readMachineSetting(name, envVar, env = process.env) {
	const value = env[envVar];
	if (value !== undefined)
		return value === "" ? {} : { text: value, source: envVar };
	const home = env.HOME || (env === process.env ? os.homedir() : "");
	let file;
	try {
		file = machineMarkerPath(name, { HOME: home });
	} catch {
		return {};
	}
	const got = readText(file);
	if (got.state === "absent") return {};
	return got.state === "read"
		? { text: got.data, source: file }
		: { problem: `${file}: ${got.message}` };
}

module.exports = { readMachineSetting };
