const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { artefactFile } = require("./dispatch-artefact.js");
const { noop } = require("./noop.js");
const { makeDir } = require("./guard-entry.js");
const { caught } = require("./caught.js");
const { readText } = require("./file-read.js");
const { REVIEW_IN_FLIGHT_PREFIX, markersDir } = require("./marker-root.js");
const { readLastModel, resolve } = require("./session-transcript.js");

/**
 * @param {string} root
 * @param {string} session
 */
const routesFile = (root, session) =>
	path.join(markersDir(root), `.dispatch-routes-${session}`);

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
		/**
		 * @param {string} session
		 * @param {string} stem
		 */
		claimStem: (session, stem) => {
			const file = path.join(markersDir(root), `.dispatch-stems-${session}`);
			const nonce = crypto.randomBytes(8).toString("hex");
			fs.appendFileSync(file, `${stem} ${nonce}\n`);
			const first = fs
				.readFileSync(file, "utf8")
				.split("\n")
				.find((line) => line.startsWith(`${stem} `));
			return first === `${stem} ${nonce}`;
		},
		/**
		 * @param {string} session
		 * @param {string} line
		 */
		hasRoute: (session, line) => {
			const read = readText(routesFile(root, session));
			if (read.state === "unreadable") throw read.error;
			return read.state === "read" && read.data.split("\n").includes(line);
		},
		/**
		 * @param {string} session
		 * @param {string} line
		 */
		recordRoute: (session, line) =>
			fs.appendFileSync(routesFile(root, session), `${line}\n`),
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
