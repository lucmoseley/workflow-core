const path = require("node:path");
const { NO_TIMEOUT, spawnRaw } = require("./child-spawn.js");
const { buildCheckoutEnv } = require("./refill-repos.js");
const { fileDistinctFromSimilar } = require("./similar-titles.js");

/**
 * @typedef {{status: number|null, signal: NodeJS.Signals | null, stdout: string, stderr: string, error?: Error}} FilerRun
 */

/**
 * @param {string} body
 * @param {string} root
 * @returns {(args: string[]) => FilerRun}
 */
const buildFilerSpawn = (body, root) => (a) =>
	spawnRaw(
		process.execPath,
		[path.join(__dirname, "..", "file-issue.js"), ...a],
		{
			input: body,
			cwd: root,
			env: buildCheckoutEnv(root),
			timeout: NO_TIMEOUT,
		},
	);

/**
 * @param {string[]} args
 * @param {string} body
 * @param {string} root
 * @param {(args: string[]) => FilerRun} [spawn]
 * @returns {FilerRun}
 */
const fileThrough = (args, body, root, spawn = buildFilerSpawn(body, root)) =>
	fileDistinctFromSimilar(args, spawn);

module.exports = { fileThrough };
