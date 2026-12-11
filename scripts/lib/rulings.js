const fs = require("node:fs");
const path = require("node:path");
const { parseJsonl } = require("./jsonl.js");

const REGISTER_REL = ".claude/rulings/register.jsonl";
const KEYS_REL = ".claude/rulings/keys.json";

// #7728
const OVERSIZE_ENTRIES = 600;
const OVERSIZE_TOKENS = 50_000;
const CHARS_PER_TOKEN = 4;

const ID = /^R[1-9]\d*$/;
const KINDS = ["ruling", "delegated"];
const CLASSES = ["binding", "evidence"];
const WORDS_KINDS = ["founder-words", "accepted-option", "founder-prose"];
const STATUSES = ["in-force", "pending", "superseded", "reversed"];
const EFFECTS = ["superseded", "modified", "distinguished"];
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DASH = "(?:—|–|--?)";

/**
 * @typedef {{ id: string, kind: "ruling" | "delegated",
 *   class: "binding" | "evidence", statement: string, wordsKind?: string,
 *   verbatim?: string, confirmed: boolean, source: string, date: string,
 *   governs: string[], keys: string[],
 *   status: "in-force" | "pending" | "superseded" | "reversed",
 *   supersededBy?: string }} Entry
 * @typedef {"complete" | string | null} SourceMark
 * @typedef {{ issues: SourceMark, ledger: SourceMark }} Watermark
 * @typedef {{ entries: Entry[], keys: Record<string, string[]>,
 *   watermark: Watermark, faults: string[] }} Register
 * @typedef {{ path: string, headings: string[] | null }} Touch
 * @typedef {{ id: string, gloss?: string }} Honoured
 * @typedef {{ id: string, effect: string, reason: string }} Departure
 * @typedef {{ honoured: Honoured[], departed: Departure[],
 *   none: string[] | null, errors: string[] }} RulingsLine
 * @typedef {{ cited: string[], touches: Touch[], keys: string[],
 *   body: string }} Artefact
 * @typedef {{ key: string, hits: string[], entries: Entry[] }} Advisory
 * @typedef {{ id: string, status: string, successor: Entry | null }} Stale
 * @typedef {{ required: Entry[], stale: Stale[], unknown: string[],
 *   advisories: Advisory[] }} Match
 */

/** @type {Watermark} */
const NOTHING_SWEPT = { issues: null, ledger: null };

/** @param {unknown} v */
const isStrings = (v) =>
	Array.isArray(v) && v.every((x) => typeof x === "string" && x.trim() !== "");

/** @param {unknown} v */
const isText = (v) => typeof v === "string" && v.trim() !== "";

/** @param {unknown} v @param {RegExp} re */
const fits = (v, re) => typeof v === "string" && re.test(v);

/** @param {Record<string, unknown>} row */
const isRetired = (row) =>
	row.status === "superseded" || row.status === "reversed";

/** @param {Record<string, unknown>} row */
const keysOf = (row) =>
	isStrings(row.keys) ? /** @type {string[]} */ (row.keys) : [];

/**
 * @typedef {(row: Record<string, unknown>) => boolean} Holds
 * @type {[Holds, string | ((row: Record<string, unknown>) => string)][]}
 */
const ENTRY_RULES = [
	[(r) => fits(r.id, ID), "id must be R<n>"],
	[
		(r) => KINDS.includes(String(r.kind)),
		`kind must be one of ${KINDS.join(", ")}`,
	],
	[
		(r) => CLASSES.includes(String(r.class)),
		`class must be one of ${CLASSES.join(", ")}`,
	],
	[
		(r) => STATUSES.includes(String(r.status)),
		`status must be one of ${STATUSES.join(", ")}`,
	],
	[(r) => isText(r.statement), "statement must be non-empty text"],
	[(r) => isText(r.source), "source must be non-empty text"],
	[(r) => fits(r.date, DATE), "date must be YYYY-MM-DD"],
	[(r) => typeof r.confirmed === "boolean", "confirmed must be true or false"],
	[(r) => isStrings(r.governs), "governs must be a list of paths"],
	[(r) => isStrings(r.keys), "keys must be a list of keys"],
	[
		(r) => r.verbatim === undefined || isText(r.verbatim),
		"verbatim must be non-empty text",
	],
	[
		(r) => r.kind !== "ruling" || WORDS_KINDS.includes(String(r.wordsKind)),
		`wordsKind must be one of ${WORDS_KINDS.join(", ")}`,
	],
	[
		(r) => r.kind !== "delegated" || r.class === "evidence",
		"a delegated entry is always class evidence",
	],
	[
		(r) => r.kind !== "delegated" || r.wordsKind === undefined,
		"a delegated entry carries no wordsKind",
	],
	[
		(r) => r.kind !== "delegated" || keysOf(r).length === 0,
		"a delegated entry carries no keys",
	],
	[
		(r) => !isRetired(r) || fits(r.supersededBy, ID),
		(r) => `a ${r.status} entry names its successor in supersededBy`,
	],
	[
		(r) => isRetired(r) || r.supersededBy === undefined,
		(r) => `a ${r.status} entry carries no supersededBy`,
	],
];

/**
 * @param {Record<string, unknown>} row
 * @param {Record<string, string[]>} keys
 * @returns {string[]}
 */
const entryFaults = (row, keys) => [
	...ENTRY_RULES.flatMap(([holds, said]) =>
		holds(row) ? [] : [typeof said === "string" ? said : said(row)],
	),
	...keysOf(row)
		.filter((k) => !(k in keys))
		.map((k) => `key ${k} is not in ${KEYS_REL}`),
];

/** @param {unknown} v @returns {v is SourceMark} */
const isMark = (v) =>
	v === null || v === "complete" || (typeof v === "string" && DATE.test(v));

/**
 * @param {string} text
 * @returns {{ keys: Record<string, string[]>, faults: string[] }}
 */
function parseKeys(text) {
	/** @type {unknown} */
	let value;
	try {
		value = JSON.parse(text);
	} catch (e) {
		return { keys: {}, faults: [`${KEYS_REL} is not JSON: ${String(e)}`] };
	}
	if (typeof value !== "object" || value === null || Array.isArray(value))
		return {
			keys: {},
			faults: [`${KEYS_REL} maps each key to its synonyms`],
		};
	/** @type {Record<string, string[]>} */
	const keys = {};
	const faults = [];
	for (const [k, syns] of Object.entries(value)) {
		if (Array.isArray(syns) && syns.length === 0) keys[k] = [];
		else if (isStrings(syns)) keys[k] = /** @type {string[]} */ (syns);
		else faults.push(`${KEYS_REL}: ${k}'s synonyms must be a list of words`);
	}
	return { keys, faults };
}

/**
 * @param {unknown} value
 * @returns {Watermark | null}
 */
function readWatermark(value) {
	const w = /** @type {Record<string, unknown>} */ (value ?? {});
	return isMark(w.issues) && isMark(w.ledger)
		? { issues: w.issues, ledger: w.ledger }
		: null;
}

/**
 * @param {string} registerText
 * @param {string} keysText
 * @returns {Register}
 */
function parseRegister(registerText, keysText) {
	const { keys, faults } = keysText
		? parseKeys(keysText)
		: { keys: {}, faults: [] };
	/** @type {Entry[]} */
	const entries = [];
	let watermark = NOTHING_SWEPT;
	const seen = new Set();
	const read = parseJsonl(registerText);
	for (const n of read.bad)
		faults.push(`${REGISTER_REL}:${n} is not a JSON object`);
	for (const { row: obj, line } of read.entries) {
		const at = `${REGISTER_REL}:${line}`;
		if ("watermark" in obj) {
			const w = readWatermark(obj.watermark);
			if (w) watermark = w;
			else
				faults.push(
					`${at}: each watermark source is "complete", a YYYY-MM-DD date or null`,
				);
			continue;
		}
		const bad = entryFaults(obj, keys);
		if (seen.has(obj.id)) bad.push(`id ${obj.id} is used twice`);
		if (bad.length > 0) {
			faults.push(`${at}: ${bad.join("; ")}`);
			continue;
		}
		seen.add(obj.id);
		entries.push(/** @type {Entry} */ (obj));
	}
	for (const e of entries)
		if (e.supersededBy && !seen.has(e.supersededBy))
			faults.push(
				`${e.id}'s successor ${e.supersededBy} is not in the register`,
			);
	return { entries, keys, watermark, faults };
}

/** @param {string} file */
const readOrEmpty = (file) => {
	try {
		return fs.readFileSync(file, "utf8");
	} catch (e) {
		if (/** @type {NodeJS.ErrnoException} */ (e).code === "ENOENT") return "";
		throw e;
	}
};

/**
 * @param {string} root
 * @returns {Register}
 */
function loadRegister(root) {
	const text = readOrEmpty(path.join(root, REGISTER_REL));
	if (!text)
		return { entries: [], keys: {}, watermark: NOTHING_SWEPT, faults: [] };
	return parseRegister(text, readOrEmpty(path.join(root, KEYS_REL)));
}

/** @param {Register} reg */
const inForce = (reg) => reg.entries.filter((e) => e.status === "in-force");

/**
 * @param {Register} reg
 */
const isInert = (reg) => reg.faults.length === 0 && inForce(reg).length === 0;

/** @param {Watermark} w */
const isComplete = (w) => w.issues === "complete" && w.ledger === "complete";

/** @param {SourceMark} mark @param {string} what */
const sourceMark = (mark, what) => {
	if (mark === "complete") return `${what} complete`;
	if (mark === null) return `${what} not swept`;
	return `${what} swept back to ${mark}`;
};

/**
 * @param {Register} reg
 * @returns {string | null}
 */
function watermarkLine(reg) {
	const w = reg.watermark;
	if (isComplete(w)) return null;
	return `Back-fill incomplete (${sourceMark(w.issues, "closed issues")}; ${sourceMark(w.ledger, "the delegated-decision ledger")}): the register may be missing rulings, so a match here is not an all-clear.`;
}

/**
 * @param {Register} reg
 * @returns {string | null}
 */
function unsweptSearch(reg) {
	const mark = reg.watermark.issues;
	if (mark === "complete") return null;
	return mark === null
		? "Search every closed issue on this subject for a founder ruling the register does not yet hold."
		: `Search the closed issues on this subject closed before ${mark} for a founder ruling the register does not yet hold.`;
}

/** @param {string} s */
const slug = (s) =>
	s
		.toLowerCase()
		.replace(/[`*_]/g, "")
		.split(/[^a-z0-9]+/)
		.filter(Boolean)
		.join("-");

/** @param {string} spec */
function splitPath(spec) {
	const hash = spec.indexOf("#");
	return hash < 0
		? { file: spec, heading: null }
		: { file: spec.slice(0, hash), heading: spec.slice(hash + 1) };
}

/**
 * @param {string} gov
 * @param {Touch} touch
 */
function governs(gov, touch) {
	const { file, heading } = splitPath(gov);
	if (file.endsWith("/")) return touch.path.startsWith(file);
	if (touch.path.endsWith("/")) return file.startsWith(touch.path);
	if (file !== touch.path) return false;
	if (heading === null || touch.headings === null) return true;
	if (!/\.md$/i.test(file)) return true;
	return touch.headings.some((h) => slug(h) === slug(heading));
}

/** @param {string} raw */
function headingText(raw) {
	let t = raw.trim();
	while (t.endsWith("#")) t = t.slice(0, -1);
	return t.trim();
}

/**
 * @param {string} text
 * @param {number[]} lines
 * @returns {string[]}
 */
function headingsAt(text, lines) {
	const rows = text.split("\n");
	/** @type {(string | null)[]} */
	const section = [];
	/** @type {string | null} */
	let current = null;
	for (const row of rows) {
		const m = /^#{1,6}\s(.*)$/.exec(row);
		if (m) current = headingText(m[1] ?? "");
		section.push(current);
	}
	const out = new Set();
	for (const n of lines) {
		const h = section[Math.min(Math.max(n, 1), rows.length) - 1];
		if (h !== null && h !== undefined) out.add(h);
	}
	return [...out];
}

/**
 * @param {Entry} e
 * @param {Touch[]} touches
 */
const governsAny = (e, touches) =>
	e.governs.some((g) => touches.some((t) => governs(g, t)));

/** @param {Register} reg @param {string} id */
const byId = (reg, id) => reg.entries.find((e) => e.id === id);

/**
 * @param {Register} reg
 * @param {Entry} e
 * @returns {Entry | null}
 */
function successorOf(reg, e) {
	const seen = new Set([e.id]);
	let at = e;
	while (at.supersededBy) {
		const next = byId(reg, at.supersededBy);
		if (!next || seen.has(next.id)) return null;
		seen.add(next.id);
		at = next;
		if (at.status === "in-force") return at;
	}
	return null;
}

/** @param {string} word */
const escapeRe = (word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * @param {string} body
 * @param {string} word
 */
const hits = (body, word) =>
	new RegExp(`(?<![\\w-])${escapeRe(word)}`, "i").test(body);

/**
 * @param {Register} reg
 * @param {Artefact} a
 * @returns {Match}
 */
function match(reg, a) {
	const live = inForce(reg);
	/** @type {Stale[]} */
	const stale = [];
	/** @type {string[]} */
	const unknown = [];
	for (const id of a.cited) {
		const e = byId(reg, id);
		if (!e) unknown.push(id);
		else if (e.status !== "in-force")
			stale.push({ id, status: e.status, successor: successorOf(reg, e) });
	}
	const required = live.filter(
		(e) => governsAny(e, a.touches) || e.keys.some((k) => a.keys.includes(k)),
	);
	/** @type {Advisory[]} */
	const advisories = [];
	for (const [key, synonyms] of Object.entries(reg.keys)) {
		if (a.keys.includes(key)) continue;
		const found = [key, ...synonyms].filter((w) => hits(a.body, w));
		if (found.length === 0) continue;
		const entries = live.filter(
			(e) => e.keys.includes(key) && !required.includes(e),
		);
		if (entries.length > 0) advisories.push({ key, hits: found, entries });
	}
	return { required, stale, unknown, advisories };
}

const LINE_LABEL = (/** @type {string} */ name) =>
	new RegExp(`^\\s*(?:[-*]\\s+)?\\**${name}:\\**\\s*(.*)$`, "i");
const RULINGS_LABEL = LINE_LABEL("Rulings");
const HONOURED = /^(R[1-9]\d*)(?:\s+\((.*)\))?$/;
const DEPARTED = new RegExp(
	String.raw`^(R[1-9]\d*)\s+departed\s+${DASH}\s+(\w+):\s*(\S.*)$`,
);
const NONE = new RegExp(String.raw`^none\s+${DASH}\s+keys checked:(.*)$`, "i");

/** @param {string} value */
const listOf = (value) =>
	value
		.split(",")
		.map((s) => s.trim().replace(/^`|`$/g, ""))
		.filter(Boolean);

/**
 * @param {string} text
 * @param {RegExp} label
 * @returns {string[]}
 */
const labelled = (text, label) =>
	text.split("\n").flatMap((l) => {
		const m = label.exec(l);
		return m ? [(m[1] ?? "").trim()] : [];
	});

/**
 * @param {RulingsLine} out
 * @param {string} item
 */
function readItem(out, item) {
	const h = HONOURED.exec(item);
	if (h) {
		out.honoured.push({ id: h[1] ?? "", gloss: h[2] });
		return;
	}
	const d = DEPARTED.exec(item);
	if (!d) {
		out.errors.push(`"${item}" is not an entry id, a departure or none`);
		return;
	}
	const [, id = "", effect = "", reason = ""] = d;
	if (EFFECTS.includes(effect)) out.departed.push({ id, effect, reason });
	else
		out.errors.push(
			`${id}'s departure effect "${effect}" is not one of ${EFFECTS.join(", ")}`,
		);
}

/**
 * @param {string} text
 * @returns {RulingsLine | null}
 */
function parseRulings(text) {
	const values = labelled(text, RULINGS_LABEL);
	if (values.length === 0) return null;
	/** @type {RulingsLine} */
	const out = { honoured: [], departed: [], none: null, errors: [] };
	for (const value of values) {
		const none = NONE.exec(value);
		if (none) {
			out.none = [...(out.none ?? []), ...listOf(none[1] ?? "")];
			continue;
		}
		for (const raw of value.split(/,\s*(?=R[1-9]\d*\b)/))
			readItem(out, raw.trim());
	}
	if (out.none !== null && (out.honoured.length > 0 || out.departed.length > 0))
		out.errors.push("a Rulings: line that says none names no entry");
	return out;
}

/** @param {string} text */
const parseKeysLine = (text) =>
	labelled(text, LINE_LABEL("Keys")).flatMap(listOf);

/**
 * @param {string} text
 * @returns {Touch[]}
 */
const parsePathsLine = (text) =>
	labelled(text, LINE_LABEL("Paths"))
		.flatMap(listOf)
		.map((spec) => {
			const { file, heading } = splitPath(spec);
			return { path: file, headings: heading === null ? null : [heading] };
		});

/** @param {RulingsLine | null} line */
const citedIn = (line) =>
	line
		? [...line.honoured.map((h) => h.id), ...line.departed.map((d) => d.id)]
		: [];

/**
 * @param {string} text
 * @param {Touch[]} [touched]
 * @returns {{ line: RulingsLine | null, artefact: Artefact }}
 */
function readArtefact(text, touched = []) {
	const line = parseRulings(text);
	return {
		line,
		artefact: {
			cited: citedIn(line),
			touches: [...touched, ...parsePathsLine(text)],
			keys: parseKeysLine(text),
			body: text,
		},
	};
}

/** @param {Entry} e */
const describe = (e) =>
	`${e.id} (${e.kind === "delegated" ? "delegated, evidence" : e.class}${e.keys.length > 0 ? `; keys: ${e.keys.join(", ")}` : ""}${e.governs.length > 0 ? `; governs: ${e.governs.join(", ")}` : ""}) — "${e.statement}" — ${e.source}`;

/**
 * @param {Register} reg
 * @param {string[]} checked
 * @returns {string[]}
 */
function noneRefusals(reg, checked) {
	const listed = Object.keys(reg.keys);
	const out = checked
		.filter((k) => !listed.includes(k))
		.map((k) => `key ${k} is not in ${KEYS_REL}`);
	if (checked.length === 0 && listed.length > 0)
		out.push(`none names the keys it checked, from ${KEYS_REL}`);
	return out;
}

/**
 * @param {Register} reg
 * @param {RulingsLine} line
 * @param {Match} m
 * @returns {string[]}
 */
function lineRefusals(reg, line, m) {
	const out = [...line.errors];
	const named = new Set(citedIn(line));
	for (const e of m.required.filter((r) => !named.has(r.id)))
		out.push(`it leaves out ${describe(e)}`);
	for (const s of m.stale)
		out.push(
			`${s.id} is ${s.status}; ${s.successor ? `cite its successor ${describe(s.successor)}` : "no in-force entry succeeds it"}`,
		);
	for (const id of m.unknown) out.push(`${id} is not in the register`);
	for (const d of line.departed)
		if (byId(reg, d.id)?.class === "binding")
			out.push(
				`${d.id} is binding, so it cannot be departed from: the only route past it is a round asking the founder to reverse it`,
			);
	if (line.none !== null) out.push(...noneRefusals(reg, line.none));
	return out;
}

/** @param {Register} reg */
const faultRefusals = (reg) =>
	reg.faults.map((f) => `the register is malformed: ${f}`);

const GRAMMAR =
	"Write it as `Rulings: R<n>[, R<n>…]`, a departure from an evidence entry as `R<n> departed — superseded|modified|distinguished: <reason>`, or `Rulings: none — keys checked: <key>[, <key>…]`; declare keys on a `Keys:` line and governed paths on a `Paths:` line.";

/**
 * @typedef {{ refusals: string[], advisories: string[], match: Match | null }} Verdict
 */

/**
 * @param {Register} reg
 * @param {string} body
 * @returns {Verdict}
 */
function filingVerdict(reg, body) {
	if (isInert(reg)) return { refusals: [], advisories: [], match: null };
	if (reg.faults.length > 0)
		return { refusals: faultRefusals(reg), advisories: [], match: null };
	const { line, artefact } = readArtefact(body);
	const m = match(reg, artefact);
	const advisories = m.advisories.map(
		(a) =>
			`the body says ${a.hits.map((h) => `"${h}"`).join(", ")} but declares no key ${a.key}; if it is on that subject, declare it and name ${a.entries.map((e) => describe(e)).join("; ")}`,
	);
	if (line === null)
		return {
			refusals: [`the body carries no \`Rulings:\` line. ${GRAMMAR}`],
			advisories,
			match: m,
		};
	return { refusals: lineRefusals(reg, line, m), advisories, match: m };
}

/**
 * @param {Register} reg
 * @param {Touch[]} touched
 * @param {string} message
 * @returns {Verdict}
 */
function commitVerdict(reg, touched, message) {
	if (isInert(reg)) return { refusals: [], advisories: [], match: null };
	if (reg.faults.length > 0)
		return { refusals: faultRefusals(reg), advisories: [], match: null };
	const line = parseRulings(message);
	const m = match(reg, {
		cited: citedIn(line),
		touches: touched,
		keys: [],
		body: "",
	});
	m.advisories = [];
	if (line === null)
		return {
			refusals:
				m.required.length > 0
					? [
							`it touches a governed path, and its message carries no \`Rulings:\` trailer naming ${m.required.map((e) => e.id).join(", ")}`,
						]
					: [],
			advisories: [],
			match: m,
		};
	return { refusals: lineRefusals(reg, line, m), advisories: [], match: m };
}

/**
 * @param {Register} reg
 * @param {string} issueBody
 * @param {string} comment
 * @returns {string | null}
 */
function closeAdvice(reg, issueBody, comment) {
	if (isInert(reg)) return null;
	if (reg.faults.length > 0)
		return `The rulings register is malformed, so this close was not checked against it:\n${reg.faults.map((f) => `  ${f}`).join("\n")}\n`;
	const both = `${issueBody}\n${comment}`;
	const { artefact } = readArtefact(both);
	const m = match(reg, artefact);
	const cited = entriesNamed(reg, artefact.cited).filter(
		(e) => e.status === "in-force",
	);
	const listed = [...new Set([...m.required, ...cited])];
	if (listed.length === 0) return null;
	const mark = watermarkLine(reg);
	return `Rulings in force on this ticket's keys and paths — check the close text does not contradict, narrow or carve an exception out of a binding one (advice):\n${listed.map((e) => `  ${describe(e)}`).join("\n")}\n${mark ? `${mark}\n` : ""}`;
}

/**
 * @param {Register} reg
 * @returns {{ text: string, count: number, tokens: number, oversize: boolean }}
 */
function renderInForce(reg) {
	const rulings = inForce(reg).filter((e) => e.kind === "ruling");
	const mark = watermarkLine(reg);
	const lines = [
		`The rulings register holds ${rulings.length} in-force ruling(s):`,
		...rulings.map(
			(e) => `  ${describe(e)}${e.confirmed ? "" : " [unconfirmed]"}`,
		),
		...(mark ? [mark] : []),
	];
	const text = `${lines.join("\n")}\n`;
	const tokens = Math.ceil(text.length / CHARS_PER_TOKEN);
	return {
		text,
		count: rulings.length,
		tokens,
		oversize: rulings.length > OVERSIZE_ENTRIES || tokens > OVERSIZE_TOKENS,
	};
}

/**
 * @param {Register} reg
 * @param {string[]} ids
 * @returns {Entry[]}
 */
const entriesNamed = (reg, ids) =>
	[...new Set(ids)].flatMap((id) => {
		const e = byId(reg, id);
		return e ? [e] : [];
	});

module.exports = {
	KEYS_REL,
	OVERSIZE_ENTRIES,
	OVERSIZE_TOKENS,
	REGISTER_REL,
	closeAdvice,
	commitVerdict,
	describe,
	entriesNamed,
	filingVerdict,
	headingsAt,
	isInert,
	loadRegister,
	match,
	parseRegister,
	parseRulings,
	readArtefact,
	renderInForce,
	unsweptSearch,
	watermarkLine,
};
