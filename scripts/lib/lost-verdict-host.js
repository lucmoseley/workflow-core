const fs = require("node:fs");
const { caught } = require("./caught.js");
const { ASSUMED_WRAPPER_PORTS } = require("./suite-launch.js");
const { readConfig } = require("./workflow-core-config.js");

/**
 * @param {import("./kit-context.js").PortEnv} env
 * @returns {import("./lost-verdict.js").VerdictPorts}
 */
function buildHostPorts({ root, payload, log }) {
	// workflow-core#6035
	/** @type {string | undefined} */
	let logRoot;
	const readLogRoot = () => {
		logRoot ??= require("./git.js").repoRoot(root) ?? root;
		return logRoot;
	};
	return {
		payload,
		readLogRoot,
		readRuns: (session) =>
			require("./test-log.js").readRuns(readLogRoot(), session),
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
		isWrapperScript: ASSUMED_WRAPPER_PORTS.isWrapperScript,
	};
}

module.exports = { buildHostPorts };
