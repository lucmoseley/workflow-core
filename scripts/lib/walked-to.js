const fs = require("node:fs");
const path = require("node:path");
const { compareVersions, parseTag } = require("./compare-versions.js");
const { execGit } = require("./git.js");
const { asObject } = require("./json-shape.mts");
const { CONFIG_PATH } = require("./workflow-core-config.js");

/**
 * @param {string} text
 * @returns {string|null}
 */
function parseWalkedTo(text) {
	try {
		const walkedTo = asObject(JSON.parse(text))?.walkedTo;
		return typeof walkedTo === "string" ? walkedTo : null;
	} catch {
		return null;
	}
}

/**
 * @param {string} root
 * @returns {string|null}
 */
function readWalkedTo(root) {
	try {
		return parseWalkedTo(fs.readFileSync(path.join(root, CONFIG_PATH), "utf8"));
	} catch {
		return null;
	}
}

/**
 * @param {string} root
 * @returns {string|null}
 */
function readCommittedWalkedTo(root) {
	try {
		return parseWalkedTo(
			String(
				execGit(["show", `HEAD:${CONFIG_PATH}`], {
					cwd: root,
					encoding: "utf8",
					stdio: ["ignore", "pipe", "ignore"],
				}),
			),
		);
	} catch {
		return null;
	}
}

/**
 * @param {string} root
 * @param {string} tag
 * @returns {boolean}
 */
function hasWalkedThrough(root, tag) {
	const walked = readCommittedWalkedTo(root);
	if (walked === null) return false;
	const held = parseTag(walked);
	const want = parseTag(tag);
	return held !== null && want !== null
		? compareVersions(held, want) >= 0
		: walked === tag;
}

module.exports = { readWalkedTo, hasWalkedThrough };
