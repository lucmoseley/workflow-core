const { spawnOrThrow } = require("./child-spawn.js");
const { spawnTimeout } = require("./hook-deadline.js");
const { foldPostedCall } = require("./gh-posted.mts");

// measured 53 MB across 14,433 comments, workflow-core#5355
const MAX_BUFFER = 256e6;

// measured 8-187 s over 114 calls under load, workflow-core#2677
const GH_TIMEOUT_MS = 300_000;

const ghBinary = () => process.env.WFC_GH || "gh";

/**
 * @param {string[]} args
 * @param {import("node:child_process").ExecFileSyncOptions} opts
 * @returns {string}
 */
function ghUnrouted(args, opts) {
	const posted = foldPostedCall(args, opts);
	const out = spawnOrThrow(ghBinary(), posted.args, {
		stdio: ["ignore", "pipe", "pipe"],
		maxBuffer: MAX_BUFFER,
		...posted.opts,
		timeout: spawnTimeout(opts.timeout ?? GH_TIMEOUT_MS),
	});
	require("./posted-comments.mts").ledgerCommentFrom(args, String(out));
	return out;
}

const readGhLogin = () =>
	ghUnrouted(["api", "user", "--jq", ".login"], { timeout: 15_000 }).trim();

module.exports = {
	ghBinary,
	ghUnrouted,
	readGhLogin,
	MAX_BUFFER,
	GH_TIMEOUT_MS,
};
