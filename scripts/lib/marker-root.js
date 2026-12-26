const fs = require("node:fs");
const path = require("node:path");
const { ignoreFailure } = require("./caught.js");
const { hostRoot } = require("./host-root.js");

/**
 * @param {string} dir
 * @returns {string}
 */
function ensure(dir) {
	ignoreFailure(() => fs.mkdirSync(dir, { recursive: true }));
	return dir;
}

/**
 * @param {string} [root]
 * @returns {string}
 */
const MARKERS_REL = path.join(".claude", "tmp", "markers");

const PASS_MARKER_PREFIXES = [".concision-pass-", ".codereview-pass-"];

const SELF_PLUGIN_PREFIX = ".self-plugin-loaded-";

const REVIEW_IN_FLIGHT_PREFIX = ".codereview-inflight-";

const AFTER_COMMIT_LEDGER_DIR = "after-commit-runs";

const AFTER_COMMIT_LOG_DIR = "after-commit-logs";

function markersDir(root = hostRoot()) {
	return ensure(path.join(root, MARKERS_REL));
}

module.exports = {
	AFTER_COMMIT_LEDGER_DIR,
	AFTER_COMMIT_LOG_DIR,
	MARKERS_REL,
	markersDir,
	PASS_MARKER_PREFIXES,
	REVIEW_IN_FLIGHT_PREFIX,
	SELF_PLUGIN_PREFIX,
};
