const { spawnSync } = require("node:child_process");
const path = require("node:path");
const { spawnTimeout } = require("./hook-deadline.js");

const SCRIPT = path.join(__dirname, "..", "place-new-issue.sh");
// #5528 guess: the script's 3s session lookup plus two 2s issue lookups; spawnTimeout cuts it to the dispatch's PostToolUse budget
const PLACE_TIMEOUT_MS = 7000;

// #6704
function buildHostPorts() {
	return {
		/** @param {Record<string, unknown>} payload */
		placeIssue: (payload) => {
			const r = spawnSync("bash", [SCRIPT], {
				input: JSON.stringify(payload),
				encoding: "utf8",
				timeout: spawnTimeout(PLACE_TIMEOUT_MS),
			});
			if (r.error) throw r.error;
			return r.stdout.trim() || null;
		},
	};
}

module.exports = { buildHostPorts };
