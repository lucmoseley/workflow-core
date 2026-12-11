const fs = require("node:fs");
const nodePath = require("node:path");
const { parseErrLine } = require("./gh.js");
const writeSetCache = require("./write-set-cache.js");
const writeSetPredict = require("./write-set-predict.js");

/** @typedef {import("./pick-next-collisions.js").TrackedFiles} TrackedFiles */
/** @typedef {import("./write-set-predict.js").Issue} Issue */

/** @typedef {import("./write-set-cache.js").WarmEntry} WarmEntry */
/** @typedef {Extract<WarmEntry, {provisional: true}> & {replaced?: string}} ProvisionalCacheEntry */
/** @typedef {Extract<WarmEntry, {provisional: false}>} BandReadCacheEntry */
/** @typedef {BandReadCacheEntry | ProvisionalCacheEntry} CacheEntry */

/**
 * @typedef {object} CacheMiss
 * @property {number} number
 * @property {string} state
 * @property {string} bodyHash
 * @property {string[]|null} gonePaths
 */

/** @typedef {{warm: WarmEntry[], cold: CacheMiss[]}} CacheSplit */

/** @param {WarmEntry} w @returns {w is BandReadCacheEntry} */
const isBandRead = (w) => !w.provisional;
/** @param {WarmEntry} w @returns {w is ProvisionalCacheEntry} */
const isProvisional = (w) => w.provisional;

/**
 * @param {string} root
 * @param {ProvisionalCacheEntry[]} predictions
 * @param {Map<number | undefined, Issue>} byNumber
 * @param {boolean} enabled
 */
function dropRefused(root, predictions, byNumber, enabled) {
	/** @type {ProvisionalCacheEntry[]} */
	const held = [];
	/** @type {CacheMiss[]} */
	const cold = [];
	/** @type {{number: number, why: string}[]} */
	const skipped = [];
	for (const entry of predictions) {
		const issue = byNumber.get(entry.number);
		const refused = issue ? writeSetPredict.refusalOf(issue) : null;
		if (!refused) {
			held.push(entry);
			continue;
		}
		/** @type {{ok: true} | {ok: false, error: string}} */
		const removed = enabled
			? writeSetCache.removeEntry(root, entry.number)
			: { ok: true };
		cold.push({
			number: entry.number,
			state: "cold",
			bodyHash: entry.bodyHash,
			gonePaths: null,
		});
		skipped.push({
			number: entry.number,
			why: removed.ok
				? refused
				: `${refused}; its stored prediction could not be removed: ${removed.error}`,
		});
	}
	return { held, cold, skipped };
}

/**
 * @param {string} root
 * @param {Issue[]} frontier
 * @param {{ tracked: TrackedFiles, split: CacheSplit, enabled: boolean }} opts
 */
function prewarm(root, frontier, { tracked, split, enabled }) {
	const byNumber = new Map(frontier.map((i) => [i.number, i]));
	const warm = split.warm.filter(isBandRead);
	const { held, cold, skipped } = dropRefused(
		root,
		split.warm.filter(isProvisional),
		byNumber,
		enabled,
	);
	if (!enabled)
		return {
			warm,
			provisional: held,
			cold: [...cold, ...split.cold],
			skipped,
			enabled,
		};

	/** @type {ProvisionalCacheEntry[]} */
	const provisional = [];
	/**
	 * @param {number} number
	 * @param {string} replaced
	 * @returns {string|null}
	 */
	const derive = (number, replaced) => {
		const issue = byNumber.get(number);
		if (!issue) return "not on the frontier this run read";
		const r = writeSetPredict.storeProvisional(root, issue, tracked);
		if (!r.ok) return String(r.why);
		provisional.push({ number, ...r.entry, unrevalidated: false, replaced });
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
