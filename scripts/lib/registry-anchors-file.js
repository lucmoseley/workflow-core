const { asObject, isStringRecord } = require("./json-shape.mts");

const ANCHORS = ".claude/guard-registry-anchors.json";

const IMPLICIT_MANIFEST = ".claude/implicit-behaviours.json";

/**
 * @param {string} text
 * @returns {Record<string, string>|null}
 */
function parseRows(text) {
	try {
		/** @type {unknown} */
		const v = JSON.parse(text);
		return isStringRecord(v) ? v : null;
	} catch {
		return null;
	}
}

const ANCHOR_SEP = ":";

/**
 * @param {string} closure
 * @param {string} own
 */
const buildAnchorRow = (closure, own) => `${closure}${ANCHOR_SEP}${own}`;

/**
 * @param {string} row
 * @returns {{ closure: string, own: string | null }}
 */
function parseAnchorRow(row) {
	const at = row.indexOf(ANCHOR_SEP);
	return at < 0
		? { closure: row, own: null }
		: { closure: row.slice(0, at), own: row.slice(at + 1) };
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
 * @param {string} key
 * @param {string} text
 * @param {string} rel
 * @returns {Record<string, unknown> | null}
 */
function implicitRowOfText(key, text, rel) {
	let known = manifestCache.get(key);
	if (known?.text !== text) {
		known = { text, rows: parseManifest(text) };
		manifestCache.set(key, known);
	}
	return rowOf(known.rows, rel);
}

/**
 * @param {Record<string, unknown>} rows
 * @param {string} rel
 * @returns {Record<string, unknown> | null}
 */
function rowOf(rows, rel) {
	return asObject(rows[rel]);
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

/**
 * @param {string} recorded
 * @param {Pick<import("./guard-digest.js").Digest, "digest" | "own">} now
 * @returns {"fresh" | "STALE-PROSE" | "LIBRARY-MOVED"}
 */
function anchorKind(recorded, now) {
	const was = parseAnchorRow(recorded);
	if (was.closure === now.digest) return "fresh";
	return was.own !== null && was.own === now.own
		? "LIBRARY-MOVED"
		: "STALE-PROSE";
}

const LIBRARY_REANCHOR = "--reanchor-library-moved";

module.exports = {
	ANCHORS,
	LIBRARY_REANCHOR,
	anchorKind,
	IMPLICIT_MANIFEST,
	buildAnchorRow,
	buildAnchorsText,
	implicitRowOfText,
	hashedRowForm,
	implicitRowsChanged,
	parseAnchorRow,
	parseRows,
};
