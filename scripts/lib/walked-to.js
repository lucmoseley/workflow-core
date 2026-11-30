const fs = require("node:fs");
const path = require("node:path");
const { compareVersions, parseTag } = require("./compare-versions.js");
const { CONFIG_PATH } = require("./workflow-core-config.js");

/**
 * @param {string} root
 * @returns {string|null}
 */
function readWalkedTo(root) {
	try {
		const doc = JSON.parse(
			fs.readFileSync(path.join(root, CONFIG_PATH), "utf8"),
		);
		return typeof doc.walkedTo === "string" ? doc.walkedTo : null;
	} catch {
		return null;
	}
}

/**
 * #6028
 * @param {string} root
 * @param {string} tag
 * @returns {boolean}
 */
function walkedThrough(root, tag) {
	const walked = readWalkedTo(root);
	if (walked === null) return false;
	const held = parseTag(walked);
	const want = parseTag(tag);
	return held !== null && want !== null
		? compareVersions(held, want) >= 0
		: walked === tag;
}

module.exports = { readWalkedTo, walkedThrough };
