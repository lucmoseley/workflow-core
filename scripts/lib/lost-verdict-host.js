const fs = require("node:fs");
const { caught } = require("./caught.js");
const { readConfig } = require("./workflow-core-config.js");

/**
 * @param {import("./kit-context.js").PortEnv} env
 * @returns {import("./lost-verdict.js").VerdictPorts}
 */
function buildHostPorts({ root, payload, log }) {
	// #6035
	/** @type {string | undefined} */
	let logRoot;
	const logRootOnce = () => {
		logRoot ??= require("./test-pass-marker.js").repoRoot(root) ?? root;
		return logRoot;
	};
	return {
		payload,
		logRoot: logRootOnce,
		readRuns: (session) =>
			require("./test-log.js").readRuns(logRootOnce(), session),
		readFile: (file) => fs.readFileSync(file, "utf8"),
		now: Date.now,
		runners: () => {
			try {
				return readConfig({ root, quiet: true }).suiteRunners ?? [];
			} catch (e) {
				log("suite runners unreadable", caught(e).message);
				return [];
			}
		},
		isWrapperScript: () => true,
	};
}

module.exports = { buildHostPorts };
