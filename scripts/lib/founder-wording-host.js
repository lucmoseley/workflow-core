const fs = require("node:fs");
const path = require("node:path");

const { coreRoot } = require("./script-path.js");

/**
 * @param {{ root: string, payload?: unknown }} env
 * @returns {Pick<import("./founder-wording.js").WordingPorts, "corpus" | "skillFile" | "oweRuling">}
 */
function buildHostPorts({ root, payload }) {
	return {
		oweRuling: (prompt) => {
			const sid = require("./session-id.js").fromPayload(
				/** @type {{session_id?: string} | null} */ (payload),
			);
			if (!sid) return;
			const owed = require("./rulings-owed.mts");
			owed.addDebt(sid, owed.reversalDebt(prompt), root);
		},
		corpus: () =>
			require("./workflow-core-config.js").resolveCorpus({ root, quiet: true }),
		skillFile: (name) => {
			try {
				return fs.readFileSync(
					path.join(coreRoot(), ".claude", "skills", name, "SKILL.md"),
					"utf8",
				);
			} catch {
				return null;
			}
		},
	};
}

module.exports = { buildHostPorts };
