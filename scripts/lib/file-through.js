const path = require("node:path");
const { NO_TIMEOUT, spawnRaw } = require("./child-spawn.js");
const { findFiledLine } = require("./filed-line.js");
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

/**
 * @param {FilerRun} run
 * @returns {{n: number, url: string} | {why: string, status: number|null}}
 */
function readFilerOutcome(run) {
	const filed = findFiledLine(run.stdout);
	if (filed !== null) return { n: filed.n, url: filed.url };
	if (run.status === 0)
		return {
			why: "file-issue.js exited 0 but printed no Filed #<n> line",
			status: 0,
		};
	const said = [run.stderr, run.error?.message];
	const why = (run.status === null ? said.reverse() : said)
		.map((t) => (t ?? "").trim())
		.find((t) => t !== "");
	return {
		why:
			why ??
			(run.signal === null
				? `file-issue.js exited ${run.status}`
				: `file-issue.js was killed by ${run.signal}`),
		status: run.status,
	};
}

module.exports = { fileThrough, readFilerOutcome };
