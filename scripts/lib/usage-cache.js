const os = require("node:os");
const { seatConfigJsons } = require("./config-dir.js");
const { readJson } = require("./file-read.js");
const { asObject, stringOrNull } = require("./json-shape.mts");

/**
 * @typedef {{ kind: string | null, percent: number | null, severity: string | null, resetsAt: string | null, model: string | null }} LimitBar
 */

/**
 * @typedef {{ state: "missing" } | { state: "unreadable" } | { state: "ok", fetchedAtMs: number | null, accountUuid: string | null, bars: LimitBar[] }} UsageCache
 */

/**
 * @param {import("./config-dir.js").ConfigDirValue} configDir
 * @param {string} [home]
 * @returns {UsageCache}
 */
function readUsageCache(configDir, home = os.homedir()) {
	/** @type {UsageCache} */
	let best = { state: "missing" };
	for (const file of seatConfigJsons(configDir, home)) {
		const got = readUsageFile(file);
		if (got.state === "ok") {
			if (
				best.state !== "ok" ||
				(got.fetchedAtMs ?? -1) > (best.fetchedAtMs ?? -1)
			)
				best = got;
		} else if (best.state === "missing") best = got;
	}
	return best;
}

/** @param {string} file @returns {UsageCache} */
function readUsageFile(file) {
	const got = readJson(file);
	if (got.state === "absent") return { state: "missing" };
	if (got.state === "unreadable") return { state: "unreadable" };
	const cache = asObject(asObject(got.data)?.cachedUsageUtilization);
	if (!cache) return { state: "unreadable" };
	const limits = asObject(cache.utilization)?.limits;
	const num = (/** @type {unknown} */ v) => (typeof v === "number" ? v : null);
	return {
		state: "ok",
		fetchedAtMs: num(cache.fetchedAtMs),
		accountUuid: stringOrNull(cache.accountUuid),
		bars: (Array.isArray(limits) ? limits : []).map(
			(/** @type {unknown} */ l) => {
				const bar = asObject(l);
				return {
					kind: stringOrNull(bar?.kind),
					percent: num(bar?.percent),
					severity: stringOrNull(bar?.severity),
					resetsAt: stringOrNull(bar?.resets_at),
					model: stringOrNull(
						asObject(asObject(bar?.scope)?.model)?.display_name,
					),
				};
			},
		),
	};
}

/** @param {string | null} resetsAt @param {number} now */
function hasResetPassed(resetsAt, now) {
	const at = typeof resetsAt === "string" ? Date.parse(resetsAt) : Number.NaN;
	return Number.isFinite(at) && now >= at;
}

module.exports = { readUsageCache, hasResetPassed };
