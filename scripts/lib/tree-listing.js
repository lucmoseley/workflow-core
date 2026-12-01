const fs = require("node:fs");
const path = require("node:path");
const { caught } = require("./caught.js");

// #6237
const TREE_LISTING = ".wfc-tree-listing";

/**
 * @param {string} dir
 * @param {string[]} paths
 */
function writeTreeListing(dir, paths) {
	fs.writeFileSync(path.join(dir, TREE_LISTING), paths.join("\0"));
}

/**
 * @param {string} root
 * @returns {Set<string> | undefined}
 */
function readTreeListing(root) {
	let text;
	try {
		text = fs.readFileSync(path.join(root, TREE_LISTING), "utf8");
	} catch (e) {
		if (caught(e).code === "ENOENT") return;
		throw e;
	}
	/** @type {Set<string>} */
	const listed = new Set();
	for (const rel of text.split("\0")) {
		let at = rel;
		while (at && at !== "." && !listed.has(at)) {
			listed.add(at);
			at = path.posix.dirname(at);
		}
	}
	return listed;
}

module.exports = { TREE_LISTING, writeTreeListing, readTreeListing };
