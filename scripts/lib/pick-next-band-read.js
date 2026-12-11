const fs = require("node:fs");
const nodePath = require("node:path");
const { parseErrLine } = require("./gh.js");
const writeSetCache = require("./write-set-cache.js");
const writeSetPredict = require("./write-set-predict.js");

/** @typedef {import("./pick-next-collisions.js").TrackedFiles} TrackedFiles */
/** @typedef {import("./write-set-predict.js").Issue} Issue */

/**
 * @typedef {object} StoredEntry
 * @property {string[]} writeSet
 * @property {string|null} [sizeBand]
 * @property {string|null} [gist]
 * @property {string} [derivedAt]
 * @property {string|null} [predictedSize]
 * @property {string|null} [predictKey]
 */

/** @typedef {StoredEntry & {number: number, provisional: boolean, unrevalidated: boolean, replaced?: string|null}} CacheEntry */

/**
 * @typedef {object} CacheMiss
 * @property {number} number
 * @property {string} state
 * @property {string} bodyHash
 * @property {string[]|null} gonePaths
 */

/** @typedef {{warm: CacheEntry[], cold: CacheMiss[]}} CacheSplit */

/**
 * @param {string} root
 * @param {Issue[]} frontier
 * @param {{ tracked: TrackedFiles, split: CacheSplit, enabled: boolean }} opts
 */
function prewarm(root, frontier, { tracked, split, enabled }) {
	const warm = split.warm.filter((w) => !w.provisional);
	const held = split.warm.filter((w) => w.provisional);
	if (!enabled)
		return { warm, provisional: held, cold: split.cold, skipped: [], enabled };

	const byNumber = new Map(frontier.map((i) => [i.number, i]));
	/** @type {CacheEntry[]} */
	const provisional = [];
	/** @type {CacheMiss[]} */
	const cold = [];
	/** @type {{number: number, why: string}[]} */
	const skipped = [];
	/**
	 * @param {number} number
	 * @param {string} replaced
	 * @returns {string|null}
	 */
	const derive = (number, replaced) => {
		const issue = byNumber.get(number);
		const r = issue
			? writeSetPredict.storeProvisional(root, issue, tracked)
			: { ok: false, why: "not on the frontier this run read" };
		if (!r.ok) return String(r.why);
		provisional.push({
			number,
			.../** @type {StoredEntry} */ (r.entry),
			provisional: true,
			unrevalidated: false,
			replaced,
		});
		return null;
	};

	for (const entry of held) {
		const issue = byNumber.get(entry.number);
		if (!issue || entry.predictKey === writeSetPredict.predictKey(issue)) {
			provisional.push(entry);
			continue;
		}
		const why = derive(entry.number, "predict-inputs-changed");
		if (why === null) continue;
		provisional.push(entry);
		skipped.push({
			number: entry.number,
			why: `its stale prediction is kept: ${why}`,
		});
	}
	for (const miss of split.cold) {
		const why = derive(miss.number, miss.state);
		if (why === null) continue;
		cold.push(miss);
		skipped.push({ number: miss.number, why });
	}
	return { warm, provisional, cold, skipped, enabled };
}

/**
 * @param {string} dir
 * @param {{number: number, title: string, body: string}[]} list
 */
function dumpBodies(dir, list) {
	try {
		fs.mkdirSync(dir, { recursive: true });
		for (const i of list)
			fs.writeFileSync(
				nodePath.join(dir, `${i.number}.md`),
				`# #${i.number} — ${i.title}\n\n<!-- body-hash: ${writeSetCache.bodyHash(i.body)} -->\n\n${i.body}\n`,
			);
		return { ok: true, dir, count: list.length };
	} catch (e) {
		return { ok: false, dir, count: 0, error: parseErrLine(e) };
	}
}

/**
 * @param {{nominated: unknown[]}} graph
 * @param {{cold: unknown[]}} cacheState
 * @returns {boolean}
 */
function bandReadRequiredOf(graph, cacheState) {
	return graph.nominated.length > 0 || cacheState.cold.length > 0;
}

module.exports = { bandReadRequiredOf, dumpBodies, prewarm };
