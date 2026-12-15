const { performance } = require("node:perf_hooks");
const { asObject } = require("./json-shape.mts");

/**
 * #7925
 *
 * @typedef {"hit"|"partial"|"miss"} DeriveCache
 * @typedef {{ renderS?: number, deriveCache?: DeriveCache, rowsDerived?: number,
 *   renderInWait?: true, snapshotS?: number }} RunPrep
 * @typedef {{ ms: number, derived: number, tests: number }} RenderCost
 */

const DERIVE_CACHE = /** @type {const} */ (["hit", "partial", "miss"]);

/** @type {{ renderMs: number, derived: number, tests: number, renders: number,
 *   inWait: boolean, snapshotMs: number|null }|null} */
let held = null;

function open() {
	held ??= {
		renderMs: 0,
		derived: 0,
		tests: 0,
		renders: 0,
		inWait: false,
		snapshotMs: null,
	};
	return held;
}

/** @param {RenderCost} cost @param {{ inWait?: boolean }} [at] */
function noteRender({ ms, derived, tests }, { inWait = false } = {}) {
	const h = open();
	h.renderMs += ms;
	h.derived += derived;
	h.tests += tests;
	h.renders += 1;
	if (inWait) h.inWait = true;
}

/** @param {number} ms */
function noteSnapshot(ms) {
	const h = open();
	h.snapshotMs = (h.snapshotMs ?? 0) + ms;
}

/**
 * @template T
 * @param {() => T} make
 * @returns {T}
 */
function timedSnapshot(make) {
	const from = performance.now();
	try {
		return make();
	} finally {
		noteSnapshot(performance.now() - from);
	}
}

/** @param {number} ms */
const seconds = (ms) => Math.round(ms) / 1000;

/** @param {number} derived @param {number} tests @returns {DeriveCache} */
function cacheOutcome(derived, tests) {
	if (derived === 0) return "hit";
	return derived >= tests ? "miss" : "partial";
}

/** @returns {RenderCost|null} */
function takeRenderCost() {
	if (!held || held.renders === 0) return null;
	const cost = { ms: held.renderMs, derived: held.derived, tests: held.tests };
	held = { ...held, renderMs: 0, derived: 0, tests: 0, renders: 0 };
	return cost;
}

/** @returns {RunPrep|null} */
function takePrep() {
	const h = held;
	held = null;
	if (!h) return null;
	/** @type {RunPrep} */
	const prep = {
		...(h.renders > 0
			? {
					renderS: seconds(h.renderMs),
					deriveCache: cacheOutcome(h.derived, h.tests),
					rowsDerived: h.derived,
					...(h.inWait ? { renderInWait: /** @type {const} */ (true) } : {}),
				}
			: {}),
		...(h.snapshotMs === null ? {} : { snapshotS: seconds(h.snapshotMs) }),
	};
	return Object.keys(prep).length > 0 ? prep : null;
}

/** @param {unknown} v */
const isCount = (v) => typeof v === "number" && Number.isFinite(v) && v >= 0;

/** @param {unknown} raw @returns {RunPrep|null} */
function validPrep(raw) {
	const o = asObject(raw);
	if (!o) return null;
	const cache = DERIVE_CACHE.find((c) => c === o.deriveCache);
	/** @type {RunPrep} */
	const prep = {
		...(isCount(o.renderS) ? { renderS: Number(o.renderS) } : {}),
		...(cache ? { deriveCache: cache } : {}),
		...(Number.isInteger(o.rowsDerived) && isCount(o.rowsDerived)
			? { rowsDerived: Number(o.rowsDerived) }
			: {}),
		...(o.renderInWait === true
			? { renderInWait: /** @type {const} */ (true) }
			: {}),
		...(isCount(o.snapshotS) ? { snapshotS: Number(o.snapshotS) } : {}),
	};
	return Object.keys(prep).length > 0 ? prep : null;
}

/** @param {unknown} raw @returns {RenderCost|null} */
function validRenderCost(raw) {
	const o = asObject(raw);
	if (!o) return null;
	const { ms, derived, tests } = o;
	return isCount(ms) && isCount(derived) && isCount(tests)
		? { ms: Number(ms), derived: Number(derived), tests: Number(tests) }
		: null;
}

module.exports = {
	noteRender,
	takePrep,
	takeRenderCost,
	timedSnapshot,
	validPrep,
	validRenderCost,
};
