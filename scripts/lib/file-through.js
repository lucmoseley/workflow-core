const { spawnSync } = require("node:child_process");
const path = require("node:path");
const { CHILD_MAX_BUFFER } = require("./child-buffer.mts");
const { buildCheckoutEnv } = require("./refill-repos.js");
const { fileDistinctFromSimilar } = require("./similar-titles.js");

/**
 * @param {string} body
 * @param {string} root
 */
const buildFilerSpawn = (body, root) => (/** @type {string[]} */ a) =>
	spawnSync(
		process.execPath,
		[path.join(__dirname, "..", "file-issue.js"), ...a],
		{
			input: body,
			encoding: "utf8",
			maxBuffer: CHILD_MAX_BUFFER,
			cwd: root,
			env: buildCheckoutEnv(root),
		},
	);

/**
 * @param {string[]} args
 * @param {string} body
 * @param {string} root
 */
const fileThrough = (args, body, root) =>
	fileDistinctFromSimilar(args, buildFilerSpawn(body, root));

module.exports = { buildFilerSpawn, fileThrough };
