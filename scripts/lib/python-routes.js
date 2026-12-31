const { globMatches } = require("./pathspec-glob.js");
const { requiredGroup } = require("./regex-group.mts");
const { beforeMatch } = require("./cut-at.js");
const { tableRowCells } = require("./markdown-table.mts");

/** @typedef {typeof PYTHON_KINDS[number]} PythonKind */
/** @typedef {{ glob: string, kind: string, line: number }} RouteRow */

const ROUTE_DOC = "docs/code-standards.md";
const PYTHON_KINDS = /** @type {const} */ ([
	"program",
	"test",
	"library",
	"none",
]);

const BASE_KINDS = ["hook module", "test", "shell", "program", "library"];
const HEADING = /^## Route rows\b/;
const SEPARATOR = /^\|[\s:|-]+$/;

const GLOB = /`([^`]+)`/g;

/** @param {string} cell */
const kindOf = (cell) => {
	const c = cell.trim().toLowerCase();
	const base = [...BASE_KINDS, "none"].find(
		(k) => c.startsWith(k) && !/^\w/.test(c.slice(k.length)),
	);
	return base ?? beforeMatch(c, /[:,(]/).trim();
};

/**
 * @param {string} line
 * @param {number} at
 * @param {{ rows: RouteRow[], unread: number[] }} into
 */
function readRow(line, at, { rows, unread }) {
	const [paths, kind] = tableRowCells(line);
	const globs =
		paths === undefined
			? []
			: [...paths.matchAll(GLOB)].map((m) => requiredGroup(m, 1, GLOB));
	if (!kind || globs.length === 0) unread.push(at);
	else
		for (const glob of globs) rows.push({ glob, kind: kindOf(kind), line: at });
}

/** @param {string} text */
function parseRouteRows(text) {
	const found = {
		rows: /** @type {RouteRow[]} */ ([]),
		unread: /** @type {number[]} */ ([]),
	};
	const lines = text.split("\n").map((l) => l.trim());
	const head = lines.findIndex((l) => HEADING.test(l));
	if (head === -1) return found;
	const rest = lines.slice(head + 1);
	const end = rest.findIndex((l) => /^#{1,2} /.test(l));
	const section = end === -1 ? rest : rest.slice(0, end);
	const sep = section.findIndex((l) => SEPARATOR.test(l));
	let inTable = false;
	for (const [n, line] of section.entries()) {
		const at = head + n + 2;
		if (n === sep) inTable = true;
		else if (!line.startsWith("|")) inTable = false;
		else if (inTable) readRow(line, at, found);
		else if (sep === -1 || n !== sep - 1) found.unread.push(at);
	}
	return found;
}

/**
 * @param {RouteRow[]} rows
 * @param {string} rel
 * @returns {PythonKind | undefined}
 */
function pythonRouteKind(rows, rel) {
	const row = rows.find(({ glob }) => globMatches(glob, rel));
	return row && (PYTHON_KINDS.find((k) => k === row.kind) ?? "none");
}

/** @param {number[]} unread */
const describeUnread = (unread) =>
	`${unread.map((line) => `${ROUTE_DOC}:${line}`).join(", ")}: a route row outside the table, or with no backticked glob or no kind cell, so which Python it routes is unknown — keep it in the table, with both`;

/**
 * @param {RouteRow[]} rows
 * @param {string[]} paths
 */
const hasPythonTest = (rows, paths) =>
	paths.some((p) => pythonRouteKind(rows, p) === "test");

module.exports = {
	ROUTE_DOC,
	describeUnread,
	hasPythonTest,
	parseRouteRows,
	pythonRouteKind,
};
