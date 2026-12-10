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
	/** @param {string} session */
	const stemsFile = (session) =>
		path.join(markersDir(root), `.dispatch-stems-${session}`);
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
		/**
		 * @param {string} session
		 * @param {string} stem
		 */
		stemTaken: (session, stem) => {
			try {
				return fs
					.readFileSync(stemsFile(session), "utf8")
					.split("\n")
					.includes(stem);
			} catch (e) {
				const err = caught(e);
				if (err.code !== "ENOENT")
					log(
						`scratch stems unread — this stem counted untaken: ${err.message}`,
					);
				return false;
			}
		},
		/**
		 * @param {string} session
		 * @param {string} stem
		 */
		takeStem: (session, stem) =>
			fs.appendFileSync(stemsFile(session), `${stem}\n`),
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
