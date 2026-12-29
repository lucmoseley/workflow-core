const { recordContent } = require("./arbiter-content.js");
const core = require("./arbiter-core.js");
const { recordWrite } = require("./arbiter-ledger.js");
const { readHeldBy } = require("./arbiter-lock-files.js");
const {
	readObservedBy,
	recordObservation,
} = require("./arbiter-observations.js");
const { scanChanged } = require("./arbiter-snapshots.js");

/** @typedef {import("./arbiter-records.js").Identity} Identity */

/**
 * @param {string|undefined} filePath
 * @param {string} sessionId
 */
function recordToolWrite(filePath, sessionId) {
	if (!filePath) return;
	const rel = recordWrite(filePath, sessionId);
	if (rel !== null && core.isWatched(rel))
		recordFor(rel, core.identify(sessionId));
}

/**
 * @param {string} rel
 * @param {Identity} me
 * @param {{viaBash?: boolean}} [options]
 */
function recordFor(rel, me, options) {
	return recordContent(rel, me) ?? recordObservation(rel, me, options);
}

/** @param {string} sessionId */
function refreshAfterBash(sessionId) {
	const tree = core.treeRoot();
	const held = readHeldBy(sessionId, tree);
	const observed = readObservedBy(sessionId, tree);
	if (held === null && observed === null) return;
	const me = core.identify(sessionId);
	const covered = new Set([...(held ?? []), ...(observed ?? [])]);
	for (const rel of covered) recordFor(rel, me, { viaBash: true });
	for (const rel of scanChanged(sessionId))
		if (!covered.has(rel)) recordFor(rel, me, { viaBash: true });
}

module.exports = { recordToolWrite, refreshAfterBash };
