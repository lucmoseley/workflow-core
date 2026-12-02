const fs = require("node:fs");
const path = require("node:path");
const { asObject } = require("./json-shape.mts");

const ANCHORS = ".claude/guard-registry-anchors.json";

const IMPLICIT_MANIFEST = ".claude/implicit-behaviours.json";

/** @param {unknown} v @returns {v is Record<string, string>} */
const isRows = (v) =>
	v !== null &&
	typeof v === "object" &&
	!Array.isArray(v) &&
	Object.values(v).every((d) => typeof d === "string");

/**
 * @param {string} text
 * @returns {Record<string, string>|null}
 */
function parseRows(text) {
	try {
		/** @type {unknown} */
		const v = JSON.parse(text);
		return isRows(v) ? v : null;
	} catch {
		return null;
	}
}

/** @param {Record<string, string>} rows */
function buildAnchorsText(rows) {
	const sorted = Object.fromEntries(
		Object.keys(rows)
			.sort()
			.map((k) => [k, rows[k]]),
	);
	return `${JSON.stringify(sorted, null, "\t")}\n`;
}

/** @type {Map<string, { text: string, rows: Record<string, unknown> }>} */
const manifestCache = new Map();

/**
 * @param {string} base
 * @param {string} rel
 * @returns {Record<string, unknown> | null}
 */
function implicitRowIn(base, rel) {
	let text;
	try {
		text = fs.readFileSync(path.join(base, IMPLICIT_MANIFEST), "utf8");
	} catch {
		return null;
	}
	let known = manifestCache.get(base);
	if (known?.text !== text) {
		known = { text, rows: parseManifest(text) };
		manifestCache.set(base, known);
	}
	return rowOf(known.rows, rel);
}

/**
 * @param {Record<string, unknown>} rows
 * @param {string} rel
 * @returns {Record<string, unknown> | null}
 */
function rowOf(rows, rel) {
	const row = rows[rel];
	return row !== null && typeof row === "object"
		? /** @type {Record<string, unknown>} */ (row)
		: null;
}

/**
 * @param {Record<string, unknown>} row
 */
function hashedRowForm(row) {
	return JSON.stringify(
		Object.keys(row)
			.sort()
			.map((k) => [k, row[k]]),
	);
}

/**
 * @param {string | null} before
 * @param {string | null} after
 * @returns {Set<string>}
 */
function implicitRowsChanged(before, after) {
	const was = before === null ? {} : parseManifest(before);
	const now = after === null ? {} : parseManifest(after);
	/** @type {Set<string>} */
	const changed = new Set();
	for (const rel of new Set([...Object.keys(was), ...Object.keys(now)])) {
		const a = rowOf(was, rel);
		const b = rowOf(now, rel);
		if ((a && hashedRowForm(a)) !== (b && hashedRowForm(b))) changed.add(rel);
	}
	return changed;
}

/**
 * @param {string} text
 * @returns {Record<string, unknown>}
 */
function parseManifest(text) {
	try {
		return asObject(JSON.parse(text)) ?? {};
	} catch {
		return {};
	}
}

module.exports = {
	ANCHORS,
	IMPLICIT_MANIFEST,
	buildAnchorsText,
	implicitRowIn,
	hashedRowForm,
	implicitRowsChanged,
	parseRows,
};
