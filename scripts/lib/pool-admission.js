const fs = require("node:fs");
const path = require("node:path");
const { caught } = require("./caught.js");
const { asObject } = require("./json-shape.mts");
const { requiredGroup } = require("./regex-group.mts");

const LEDGER_PATH = "docs/pool-admission-ledger.json";

const ROUTES = new Set(["no-trigger", "trigger", "pre-first-tool-call"]);

const ITEM = /^(?:[-*+]|\d+[.)])\s+(\S.*|)$/;
const ANY_ITEM = /^\s*(?:[-*+]|\d+[.)])\s/;
const FENCE = /^\s*(```|~~~)/;
const COMMENT_OPEN = /^\s*<!--/;

/** @param {string} s */
const squash = (s) => s.replace(/\s+/g, " ").trim();

/**
 * @param {string} text
 * @returns {Generator<number>}
 */
function* outsideCode(text) {
	let fence = 0;
	for (let i = 0; i < text.length; ) {
		if (text[i] === "`") {
			let run = 0;
			while (text[i + run] === "`") run++;
			if (fence === 0) fence = run;
			else if (run === fence) fence = 0;
			i += run;
			continue;
		}
		if (fence === 0) yield i;
		i++;
	}
}

/**
 * @param {string} text
 * @returns {string}
 */
function headlineOf(text) {
	if (text.startsWith("**")) {
		for (const i of outsideCode(text))
			if (i >= 2 && text.startsWith("**", i)) return squash(text.slice(2, i));
	}
	for (const i of outsideCode(text))
		if (
			/[.!?]/.test(text.charAt(i)) &&
			/^(\s|$)/.test(text.slice(i + 1, i + 2))
		)
			return squash(text.slice(0, i + 1));
	return squash(text);
}

/**
 * @param {string} markdown
 * @returns {Generator<{ line: number, raw: string } | null>}
 */
function* parseProseLines(markdown) {
	let fenced = false;
	let commented = false;
	for (const [n, raw] of markdown.split("\n").entries()) {
		if (commented) {
			if (raw.includes("-->")) commented = false;
		} else if (FENCE.test(raw)) {
			fenced = !fenced;
			yield null;
		} else if (fenced) continue;
		else if (COMMENT_OPEN.test(raw)) {
			commented = !raw.slice(raw.indexOf("<!--") + 4).includes("-->");
			yield null;
		} else yield { line: n + 1, raw };
	}
}

/**
 * @param {string} markdown
 * @returns {{ line: number, headline: string }[]}
 */
function poolItems(markdown) {
	/** @type {{ line: number, text: string }[]} */
	const items = [];
	/** @type {{ line: number, text: string } | null} */
	let open = null;
	let inBlock = false;
	for (const l of parseProseLines(markdown)) {
		if (l === null || !l.raw.trim() || l.raw.startsWith("#")) {
			open = null;
			inBlock = false;
			continue;
		}
		const m = l.raw.match(ITEM);
		if (m) {
			open = { line: l.line, text: requiredGroup(m, 1, ITEM) };
			items.push(open);
		} else if (ANY_ITEM.test(l.raw)) open = null;
		else if (open) open.text += ` ${l.raw}`;
		else if (!inBlock && l.raw.startsWith("**")) {
			open = { line: l.line, text: l.raw };
			items.push(open);
		}
		inBlock = true;
	}
	return items.map(({ line, text }) => ({ line, headline: headlineOf(text) }));
}

/**
 * @param {string} root
 * @param {string} file
 * @returns {string | undefined}
 */
function readIfPresent(root, file) {
	try {
		return fs.readFileSync(path.join(root, file), "utf8");
	} catch (e) {
		if (caught(e).code === "ENOENT") return;
		throw e;
	}
}

/**
 * @param {string} root
 * @param {string[]} files
 * @returns {{ file: string, line: number, headline: string }[]}
 */
function readPoolItems(root, files) {
	return files.flatMap((file) => {
		const text = readIfPresent(root, file);
		if (text === undefined) return [];
		return poolItems(text).map((item) => ({ file, ...item }));
	});
}

/**
 * @typedef {{ file: string, headline: string, claim: string,
 *   route: "no-trigger" | "trigger" | "pre-first-tool-call", ticket?: number }} LedgerEntry
 */

/**
 * @param {string} root
 * @returns {LedgerEntry[]}
 */
function readLedger(root) {
	const raw = readIfPresent(root, LEDGER_PATH);
	if (raw === undefined) return [];
	const entries = asObject(JSON.parse(raw))?.entries;
	if (!Array.isArray(entries))
		throw new Error(`${LEDGER_PATH} carries no "entries" array`);
	return entries.map((e, i) => parseEntry(e, `${LEDGER_PATH} entry ${i}`));
}

/**
 * @param {unknown} v
 * @returns {v is LedgerEntry["route"]}
 */
const isRoute = (v) => typeof v === "string" && ROUTES.has(v);

/**
 * @param {Record<string, unknown>} e
 * @param {string} key
 * @param {string} at
 * @returns {string}
 */
function requiredText(e, key, at) {
	const v = e[key];
	if (typeof v !== "string" || !v.trim())
		throw new Error(`${at} has no "${key}"`);
	return v;
}

/**
 * @param {unknown} v
 * @param {string} at
 * @returns {LedgerEntry}
 */
function parseEntry(v, at) {
	const e = asObject(v) ?? {};
	const file = requiredText(e, "file", at);
	const headline = requiredText(e, "headline", at);
	const claim = requiredText(e, "claim", at);
	const { route, ticket } = e;
	if (!isRoute(route))
		throw new Error(
			`${at} has route ${JSON.stringify(route)} — expected one of ${[...ROUTES].join(", ")}`,
		);
	const isTicket = typeof ticket === "number" && Number.isInteger(ticket);
	if (route === "trigger" && !isTicket)
		throw new Error(
			`${at} routes by "trigger" and names no "ticket", the /implement ticket whose guard will print it`,
		);
	return { file, headline, claim, route, ...(isTicket ? { ticket } : {}) };
}

const ABSOLUTE_SCRIPTS_PREFIX =
	/(?<=^|[\s`])(?:'\/[^']*'(?:\\''[^']*')*|\/[^\s`'"]*)\/scripts\//g;

/** @param {{ file: string, headline: string }} x */
const keyOf = (x) =>
	`${x.file}\n${squash(x.headline).replace(ABSOLUTE_SCRIPTS_PREFIX, "scripts/")}`;

/**
 * @param {{ file: string, line: number, headline: string }[]} items
 * @param {LedgerEntry[]} entries
 */
function admit(items, entries) {
	const byKey = new Map(entries.map((e) => [keyOf(e), e]));
	const inPool = new Set(items.map(keyOf));
	return {
		unadmitted: items.filter((item) => !byKey.has(keyOf(item))),
		admitted: entries.filter((e) => inPool.has(keyOf(e))),
	};
}

module.exports = {
	LEDGER_PATH,
	keyOf,
	readPoolItems,
	readLedger,
	admit,
};
