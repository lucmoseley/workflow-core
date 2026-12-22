const fs = require("node:fs");
const path = require("node:path");
const { caught } = require("./caught.js");
const { worktreeRoot } = require("./host-root.js");
const { SCRATCH_DIR } = require("./scratch-dir.js");
const { fromEnv: sessionFromEnv } = require("./session-id.js");

/** @param {string} name */
function refusalReport(name) {
	/** @type {string[]} */
	const kept = [];
	return {
		/** @param {string} text */
		keep(text) {
			kept.push(text);
			return text;
		},
		save() {
			const session = sessionFromEnv()?.slice(0, 8) ?? "nosession";
			const rel = `${SCRATCH_DIR}${name}-refused-${session}.txt`;
			try {
				const file = path.join(worktreeRoot(), rel);
				fs.mkdirSync(path.dirname(file), { recursive: true });
				fs.writeFileSync(file, kept.join(""));
			} catch (e) {
				return `this report could not be saved (${caught(e).message}).`;
			}
			return `every line above is saved in ${rel} — read it there rather than run this again.`;
		},
	};
}

module.exports = { refusalReport };
