const fs = require("node:fs");
const path = require("node:path");
const { caught } = require("./caught.js");

// #8392
const DECLINES_REL = ".claude/declines/register.jsonl";
const DISPOSITIONS = ["declined", "left", "ticketed"];
const ROUTE = /^[a-z][a-z0-9-]*$/;
const ID = /\bD([1-9]\d*)-([1-9]\d*)\b/g;

/**
 * @typedef {{ id: string, ticket: number, paths: string[], route: string,
 *   finding: string, criterion: string, effect: string, disposition: string,
 *   reason: string, owner: string, acceptedBy: string, reviewPoint: string,
 *   workaround: string, link: string, date: string }} DeclineRow
 */

const REQUIRED_TEXT = ["route", "finding", "disposition", "reason"];
const OPTIONAL_TEXT = [
	"criterion",
	"effect",
	"owner",
	"acceptedBy",
	"reviewPoint",
	"workaround",
	"link",
];

/** @param {string} root */
const registerFile = (root) => path.join(root, DECLINES_REL);

/**
 * @param {string} p
 * @returns {string | null}
 */
function normalisePath(p) {
	const trimmed = String(p).trim().replace(/^\.\//, "").replace(/\/+$/, "");
	if (!trimmed || path.isAbsolute(trimmed)) return null;
	const norm = path.posix.normalize(trimmed);
	return norm === "." || norm.split("/").includes("..") ? null : norm;
}

/**
 * @param {unknown} paths
 * @returns {string[]}
 */
function pathFaults(paths) {
	const list = Array.isArray(paths) ? paths : [];
	if (list.length === 0)
		return ["paths: at least one repo-relative artefact path is required"];
	return list
		.filter((p) => typeof p !== "string" || normalisePath(p) !== p)
		.map(
			(p) =>
				`paths: '${p}' is not a normalised repo-relative path inside the repo`,
		);
}

/**
 * @param {Record<string, unknown>} row
 * @returns {string[]}
 */
function textFaults(row) {
	const faults = REQUIRED_TEXT.filter(
		(k) => typeof row[k] !== "string" || !String(row[k]).trim(),
	).map((k) => `${k}: required`);
	const { route, disposition } = row;
	if (typeof route === "string" && route && !ROUTE.test(route))
		faults.push(`route: '${route}' is not a lower-case kebab name`);
	if (
		typeof disposition === "string" &&
		disposition &&
		!DISPOSITIONS.includes(disposition)
	)
		faults.push(`disposition: one of ${DISPOSITIONS.join(", ")}`);
	for (const k of OPTIONAL_TEXT)
		if (row[k] !== undefined && typeof row[k] !== "string")
			faults.push(`${k}: must be text`);
	return faults;
}

/**
 * @param {Record<string, unknown>} row
 * @returns {string[]}
 */
function rowFaults(row) {
	const ticketFault =
		Number.isInteger(row.ticket) && Number(row.ticket) >= 1
			? []
			: ["ticket: a positive issue number is required"];
	return [...ticketFault, ...pathFaults(row.paths), ...textFaults(row)];
}

/**
 * @param {string} root
 * @returns {DeclineRow[]}
 */
function readDeclines(root) {
	let text;
	try {
		text = fs.readFileSync(registerFile(root), "utf8");
	} catch (e) {
		if (caught(e).code === "ENOENT") return [];
		throw e;
	}
	/** @type {DeclineRow[]} */
	const rows = [];
	for (const line of text.split("\n")) {
		if (!line.trim()) continue;
		try {
			const row = JSON.parse(line);
			if (row && typeof row.id === "string" && Array.isArray(row.paths))
				rows.push(row);
		} catch {
			// a torn line is skipped; record-decline.js writes whole lines
		}
	}
	return rows;
}

/** @param {DeclineRow} row */
const isOpen = (row) => !String(row.acceptedBy ?? "").trim();

/**
 * @param {string} a
 * @param {string} b
 */
const pathsOverlap = (a, b) =>
	a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);

/**
 * @param {DeclineRow[]} rows
 * @param {string[]} paths
 * @returns {DeclineRow[]}
 */
function openRowsUnder(rows, paths) {
	const wanted = paths.flatMap((p) => normalisePath(p) ?? []);
	return rows.filter(
		(r) =>
			isOpen(r) &&
			r.paths.some((rp) => wanted.some((w) => pathsOverlap(rp, w))),
	);
}

/**
 * @param {string} text
 * @returns {Set<string>}
 */
const citedIds = (text) =>
	new Set([...String(text).matchAll(ID)].map((m) => m[0]));

/**
 * @param {DeclineRow[]} rows
 * @param {number} ticket
 */
function nextId(rows, ticket) {
	const prefix = `D${ticket}-`;
	const top = rows
		.filter((r) => r.id.startsWith(prefix))
		.map((r) => Number(r.id.slice(prefix.length)))
		.filter(Number.isInteger)
		.reduce((a, b) => Math.max(a, b), 0);
	return `${prefix}${top + 1}`;
}

/**
 * @param {string} root
 * @param {Omit<DeclineRow, "id">} row
 * @returns {DeclineRow}
 */
function appendDecline(root, row) {
	const file = registerFile(root);
	fs.mkdirSync(path.dirname(file), { recursive: true });
	const written = { id: nextId(readDeclines(root), row.ticket), ...row };
	fs.appendFileSync(file, `${JSON.stringify(written)}\n`);
	return written;
}

module.exports = {
	DECLINES_REL,
	DISPOSITIONS,
	OPTIONAL_TEXT,
	appendDecline,
	citedIds,
	isOpen,
	normalisePath,
	openRowsUnder,
	readDeclines,
	rowFaults,
};
