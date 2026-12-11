const path = require("node:path");
const { hostRoot } = require("./host-root.js");
const { markersDir } = require("./marker-root.js");
const { repoRoot } = require("./test-pass-marker.js");

const OWED_PREFIX = ".ruling-owed-";
const REGISTER_REL = ".claude/rulings/register.jsonl";
const ID = /^R[1-9]\d*$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** @param {string} [root] */
function owedStore(root) {
	const host = root ?? hostRoot();
	return markersDir(repoRoot(host) ?? host);
}

/** @param {string} sessionId @param {string} [root] */
const owedFile = (sessionId, root) =>
	path.join(owedStore(root), `${OWED_PREFIX}${sessionId}`);

module.exports = { DATE, ID, REGISTER_REL, owedFile, owedStore };
