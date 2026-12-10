const fs = require("node:fs");
const path = require("node:path");
const { artefactFile } = require("./dispatch-artefact.js");
const { noop } = require("./noop.js");
const { makeDir } = require("./guard-entry.js");
const { caught } = require("./caught.js");
const { REVIEW_IN_FLIGHT_PREFIX, markersDir } = require("./marker-root.js");
const { readLastModel, resolve } = require("./session-transcript.js");

/**
 * @param {{ root: string, log?: (what: string) => void }} env
 */
function buildHostPorts({ root, log = noop }) {
	return {
		/** @param {unknown} description */
		artefactFile: (description) => artefactFile(root, description),
		makeDir,
		/**
		 * @param {string} session
		 * @param {number} atS
		 */
		markReviewInFlight: (session, atS) =>
			fs.writeFileSync(
				path.join(markersDir(root), `${REVIEW_IN_FLIGHT_PREFIX}${session}`),
				`${atS}\n`,
			),
		/** @param {string} stem */
		claimStem: (stem) => {
			try {
				fs.writeFileSync(
					path.join(markersDir(root), `.dispatch-stem-${stem}`),
					"",
					{ flag: "wx" },
				);
				return true;
			} catch (e) {
				if (caught(e).code === "EEXIST") return false;
				throw e;
			}
		},
		/** @param {string} session */
		sessionModel: (session) => {
			if (!session) return "";
			try {
				const file = resolve({}, session);
				return file ? readLastModel(file) : "";
			} catch (e) {
				log(`session model unread — no Fable pin: ${caught(e).message}`);
				return "";
			}
		},
	};
}

module.exports = { buildHostPorts };
