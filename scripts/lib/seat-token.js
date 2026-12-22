const { parseArgs } = require("node:util");
const { spawnRaw } = require("./child-spawn.js");
const { claudeBin } = require("./claude-bin.js");
const { configDir } = require("./config-dir.js");
const { buildSeatEnv } = require("./seat-claude.js");
const { readRefreshableExpiry } = require("./seat-credentials.mts");

// measured on CLI 2.1.355: refreshes at 300.1 s left, not at 300.6 s, #8421
const REFRESH_WINDOW_MS = 300_000;
// guess, #8421
const START_LAG_MS = 2000;
// guess, #8421
const INSIDE_MS = 100;
// guess, #8421
const SETTLE_TIMEOUT_MS = 30_000;

const REFRESH_EVERY_DIR = `
bin=$1
shift
while [ $# -gt 0 ]; do
	(
		[ "$2" = 0 ] || sleep "$2"
		CLAUDE_CONFIG_DIR=$1 exec "$bin" auth status --json
	) &
	shift 2
done
wait
`;

/**
 * @param {string} dir
 * @param {number} now
 * @returns {number|null}
 */
function readRefreshDelayMs(dir, now) {
	const expiresAt = readRefreshableExpiry(dir);
	if (expiresAt === null) return null;
	const untilWindow = expiresAt - now - REFRESH_WINDOW_MS;
	if (untilWindow > START_LAG_MS) return null;
	return untilWindow > -INSIDE_MS ? untilWindow + INSIDE_MS : 0;
}

/**
 * @param {string[]} dirs
 * @param {{bin?: string, env?: NodeJS.ProcessEnv, timeoutMs?: number, spawn?: typeof spawnRaw}} [opts]
 */
function settleSeatTokens(
	dirs,
	{
		env = process.env,
		bin = claudeBin(env),
		timeoutMs = SETTLE_TIMEOUT_MS,
		spawn = spawnRaw,
	} = {},
) {
	const now = Date.now();
	const due = dirs.flatMap((dir) => {
		const delayMs = readRefreshDelayMs(dir, now);
		return delayMs === null ? [] : [dir, String(delayMs / 1000)];
	});
	if (due.length === 0) return;
	/** @type {import("node:child_process").SpawnSyncOptions & {timeout: number, detached: boolean}} */
	const opts = {
		detached: true,
		timeout: timeoutMs,
		stdio: "ignore",
		env: buildSeatEnv(env, due[0]),
	};
	// #8421
	spawn("/bin/sh", ["-c", REFRESH_EVERY_DIR, "sh", bin, ...due], opts);
}

if (require.main === module) {
	parseArgs({});
	settleSeatTokens([configDir()]);
}

module.exports = { REFRESH_WINDOW_MS, settleSeatTokens, START_LAG_MS };
