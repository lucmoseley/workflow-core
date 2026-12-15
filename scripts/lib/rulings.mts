import { createHash } from "node:crypto";
import path from "node:path";
import { readText } from "./file-read.js";
import { isObject, isStrings } from "./json-shape.mts";
import { parseJsonl } from "./jsonl.js";
import { withoutFences } from "./markdown-fence.mts";
import { escapeRe, requiredGroup } from "./regex-group.mts";

import {
	DATE,
	ID,
	ID_FORM,
	ID_SOURCE,
	KEYS_REL,
	REGISTER_REL,
} from "./rulings-paths.mts";

// guess, #7936
export const OVERSIZE_TOKENS = 150_000;
// guess, #8138
const MAX_ADVISED_IDS = 10;
// guess, #7728
const CHARS_PER_TOKEN = 4;
// guess, #7736
const DIGEST_HEX = 12;

export const digestOf = (text: string) =>
	createHash("sha256").update(text).digest("hex").slice(0, DIGEST_HEX);

const KINDS = ["ruling", "delegated"];
const CLASSES = ["binding", "evidence"];
export const WORDS_KINDS = [
	"founder-words",
	"accepted-option",
	"founder-prose",
];

export const WORDS_RULE =
	"--words names whose value the statement records, never the round's shape: founder-words where his own words in a round's answer or its record give the value; founder-prose where a message of his outside any round gives it, a value a round then priced included; accepted-option only where the value is the option's alone, in none of his words. A ruling joining his value to an accepted option is two entries, one per kind.";
export const PICKS = ["recommended", "deliberate"] as const;
type Pick = (typeof PICKS)[number];

const PICK_SET: ReadonlySet<unknown> = new Set(PICKS);

export const isPick = (v: unknown): v is Pick => PICK_SET.has(v);

export const PICK_RULE =
	"--pick says how he chose an accepted option: recommended where he took the option the round recommended and added no words of his own, which binds only on the goal, limit or preference it settles; deliberate where he took another option or added his own words, which binds fully.";
const STATUSES = ["in-force", "superseded", "reversed"];
const RETIRING = ["superseded", "reversed"];
const EFFECTS = ["superseded", "modified", "distinguished"];
const DASH = "(?:—|–|--?)";

export interface Entry {
	id: string;
	kind: "ruling" | "delegated";
	class: "binding" | "evidence";
	statement: string;
	wordsKind?: string;
	pick?: Pick;
	source: string;
	date: string;
	governs: string[];
	keys: string[];
	status: "in-force" | "superseded" | "reversed";
	supersededBy?: string;
}
type SourceMark = "complete" | string | null;
interface Watermark {
	issues: SourceMark;
	ledger: SourceMark;
}
export interface Register {
	entries: Entry[];
	keys: Record<string, string[]>;
	watermark: Watermark;
	faults: string[];
}
export interface Touch {
	path: string;
	headings: string[] | null;
}
interface Honoured {
	id: string;
	gloss?: string;
}
interface Departure {
	id: string;
	means: boolean;
	effect: string;
	reason: string;
}
interface RulingsLine {
	honoured: Honoured[];
	departed: Departure[];
	none: string[] | null;
	errors: string[];
}
interface Artefact {
	cited: string[];
	touches: Touch[];
	keys: string[];
	checked: string[];
	body: string;
}
interface Advisory {
	key: string;
	hits: string[];
	entries: Entry[];
}
interface Stale {
	id: string;
	status: string;
	successor: Entry | null;
}
interface Match {
	required: Entry[];
	stale: Stale[];
	unknown: string[];
	advisories: Advisory[];
	watermark: string | null;
}
export interface Verdict {
	refusals: string[];
	advisories: string[];
	match: Match | null;
}

const NOTHING_SWEPT: Watermark = { issues: null, ledger: null };

const isWords = (v: unknown): v is string[] =>
	isStrings(v) && v.every((x) => x.trim() !== "");

const isText = (v: unknown): v is string =>
	typeof v === "string" && v.trim() !== "";

const isMatching = (v: unknown, re: RegExp) =>
	typeof v === "string" && re.test(v);

const isRetired = (row: Record<string, unknown>) =>
	RETIRING.includes(String(row.status));

const keysOf = (row: Record<string, unknown>) =>
	isWords(row.keys) ? row.keys : [];

type Row = Record<string, unknown>;

type Rule = [(row: Row) => boolean, string | ((row: Row) => string)];

const DRAFT_RULES: Rule[] = [
	[
		(r) => KINDS.includes(String(r.kind)),
		`kind must be one of ${KINDS.join(", ")}`,
	],
	[
		(r) => CLASSES.includes(String(r.class)),
		`class must be one of ${CLASSES.join(", ")}`,
	],
	[(r) => isText(r.statement), "statement must be non-empty text"],
	[(r) => isText(r.source), "source must be non-empty text"],
	[(r) => isMatching(r.date, DATE), "date must be YYYY-MM-DD"],
	[(r) => isWords(r.governs), "governs must be a list of paths"],
	[(r) => isWords(r.keys), "keys must be a list of keys"],
	[
		(r) => r.kind !== "ruling" || WORDS_KINDS.includes(String(r.wordsKind)),
		`wordsKind must be one of ${WORDS_KINDS.join(", ")}`,
	],
	[
		(r) =>
			r.pick === undefined ||
			(r.wordsKind === "accepted-option" && isPick(r.pick)),
		`pick is one of ${PICKS.join(", ")}, and only on an accepted-option ruling`,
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
];

const ENTRY_RULES: Rule[] = [
	[(r) => isMatching(r.id, ID), `id must be ${ID_FORM}`],
	[
		(r) => STATUSES.includes(String(r.status)),
		`status must be one of ${STATUSES.join(", ")}`,
	],
	...DRAFT_RULES,
	[
		(r) => !isRetired(r) || isMatching(r.supersededBy, ID),
		(r) => `a ${String(r.status)} entry names its successor in supersededBy`,
	],
	[
		(r) => isRetired(r) || r.supersededBy === undefined,
		(r) => `a ${String(r.status)} entry carries no supersededBy`,
	],
];

const faultsOf = (rules: readonly Rule[], row: Row): string[] =>
	rules.flatMap(([holds, said]) =>
		holds(row) ? [] : [typeof said === "string" ? said : said(row)],
	);

export const draftFaults = (row: Row): string[] => faultsOf(DRAFT_RULES, row);

export const isDraftEntry = (
	row: Row,
): row is Row & Omit<Entry, "id" | "status" | "supersededBy"> =>
	draftFaults(row).length === 0;

const entryFaults = (row: Row, keys: Record<string, string[]>): string[] => [
	...faultsOf(ENTRY_RULES, row),
	...keysOf(row)
		.filter((k) => !(k in keys))
		.map((k) => `key ${k} is not in ${KEYS_REL}`),
];

const isEntry = (
	row: Row,
	keys: Record<string, string[]>,
): row is Row & Entry => entryFaults(row, keys).length === 0;

const isMark = (v: unknown): v is SourceMark =>
	v === null || v === "complete" || (typeof v === "string" && DATE.test(v));

function parseKeys(text: string): {
	keys: Record<string, string[]>;
	faults: string[];
} {
	let value: unknown;
	try {
		value = JSON.parse(text);
	} catch (e) {
		return { keys: {}, faults: [`${KEYS_REL} is not JSON: ${String(e)}`] };
	}
	if (!isObject(value))
		return { keys: {}, faults: [`${KEYS_REL} maps each key to its synonyms`] };
	const keys: Record<string, string[]> = {};
	const faults: string[] = [];
	for (const [k, syns] of Object.entries(value)) {
		if (isWords(syns)) keys[k] = syns;
		else faults.push(`${KEYS_REL}: ${k}'s synonyms must be a list of words`);
	}
	return { keys, faults };
}

function parseWatermark(value: unknown): Watermark | null {
	const w = isObject(value) ? value : {};
	return isMark(w.issues) && isMark(w.ledger)
		? { issues: w.issues, ledger: w.ledger }
		: null;
}

type ParsedRow =
	| { entry: Entry }
	| { watermark: Watermark }
	| { fault: string };

function parseRow(
	row: Row,
	at: string,
	keys: Record<string, string[]>,
	seen: ReadonlySet<unknown>,
): ParsedRow {
	if ("watermark" in row) {
		const w = parseWatermark(row.watermark);
		return w
			? { watermark: w }
			: {
					fault: `${at}: each watermark source is "complete", a YYYY-MM-DD date or null`,
				};
	}
	const bad = entryFaults(row, keys);
	if (seen.has(row.id)) bad.push(`id ${String(row.id)} is used twice`);
	if (bad.length > 0 || !isEntry(row, keys))
		return { fault: `${at}: ${bad.join("; ")}` };
	return { entry: row };
}

export function parseRegister(
	registerText: string,
	keysText: string,
): Register {
	const { keys, faults } = keysText
		? parseKeys(keysText)
		: { keys: {}, faults: [] };
	const entries: Entry[] = [];
	let watermark = NOTHING_SWEPT;
	const seen = new Set<unknown>();
	const read = parseJsonl(registerText);
	for (const n of read.bad)
		faults.push(`${REGISTER_REL}:${n} is not a JSON object`);
	for (const { row, line } of read.entries) {
		const parsed = parseRow(row, `${REGISTER_REL}:${line}`, keys, seen);
		if ("fault" in parsed) faults.push(parsed.fault);
		else if ("watermark" in parsed) watermark = parsed.watermark;
		else {
			seen.add(parsed.entry.id);
			entries.push(parsed.entry);
		}
	}
	for (const e of entries)
		if (e.supersededBy && !seen.has(e.supersededBy))
			faults.push(
				`${e.id}'s successor ${e.supersededBy} is not in the register`,
			);
	return { entries, keys, watermark, faults };
}

function readFileOr(root: string, rel: string, faults: string[]): string {
	const r = readText(path.join(root, rel));
	if (r.state === "read") return r.data;
	if (r.state === "unreadable")
		faults.push(`${rel} could not be read: ${r.message}`);
	return "";
}

export function loadRegister(root: string): Register {
	const faults: string[] = [];
	const text = readFileOr(root, REGISTER_REL, faults);
	if (!text) return { entries: [], keys: {}, watermark: NOTHING_SWEPT, faults };
	const reg = parseRegister(text, readFileOr(root, KEYS_REL, faults));
	return { ...reg, faults: [...faults, ...reg.faults] };
}

const inForce = (reg: Register) =>
	reg.entries.filter((e) => e.status === "in-force");

export const isInert = (reg: Register) =>
	reg.faults.length === 0 && inForce(reg).length === 0;

const isComplete = (w: Watermark) =>
	w.issues === "complete" && w.ledger === "complete";

const sourceMark = (mark: SourceMark, what: string) => {
	if (mark === "complete") return `${what} complete`;
	if (mark === null) return `${what} not swept`;
	return `${what} swept back to ${mark}`;
};

export function watermarkLine(reg: Register): string | null {
	const w = reg.watermark;
	if (isComplete(w)) return null;
	return `Back-fill incomplete (${sourceMark(w.issues, "closed issues")}; ${sourceMark(w.ledger, "the delegated-decision ledger")}): the register may be missing rulings, so a match here is not an all-clear.`;
}

function unsweptSearch(reg: Register): string | null {
	const mark = reg.watermark.issues;
	if (mark === "complete") return null;
	return mark === null
		? "Search every closed issue on this subject for a founder ruling the register does not yet hold."
		: `Search the closed issues on this subject closed before ${mark} for a founder ruling the register does not yet hold.`;
}

const slug = (s: string) =>
	s
		.toLowerCase()
		.replace(/[`*_]/g, "")
		.split(/[^a-z0-9]+/)
		.filter(Boolean)
		.join("-");

function splitPath(spec: string): { file: string; heading: string | null } {
	const hash = spec.indexOf("#");
	return hash < 0
		? { file: spec, heading: null }
		: { file: spec.slice(0, hash), heading: spec.slice(hash + 1) };
}

function isGoverning(gov: string, touch: Touch): boolean {
	const { file, heading } = splitPath(gov);
	if (file !== touch.path) return false;
	if (heading === null || touch.headings === null) return true;
	if (!/\.md$/i.test(file)) return true;
	return touch.headings.some((h) => slug(h) === slug(heading));
}

function headingText(raw: string): string {
	let t = raw.trim();
	while (t.endsWith("#")) t = t.slice(0, -1);
	return t.trim();
}

const HEADING = /^#{1,6}\s(.*)$/;

export function headingsAt(text: string, lines: readonly number[]): string[] {
	const rows = text.split("\n");
	const section: (string | null)[] = [];
	let current: string | null = null;
	for (const row of rows) {
		const m = HEADING.exec(row);
		if (m) current = headingText(requiredGroup(m, 1, HEADING));
		section.push(current);
	}
	const out = new Set<string>();
	for (const n of lines) {
		const h = section[Math.min(Math.max(n, 1), rows.length) - 1];
		if (h !== null && h !== undefined) out.add(h);
	}
	return [...out];
}

const isGoverningAny = (e: Entry, touches: readonly Touch[]) =>
	e.governs.some((g) => touches.some((t) => isGoverning(g, t)));

export const governingEntries = (reg: Register, touches: readonly Touch[]) =>
	inForce(reg).filter((e) => isGoverningAny(e, touches));

const isGoalOnlyBinding = (e: Entry) =>
	e.class === "binding" &&
	e.wordsKind === "accepted-option" &&
	e.pick === "recommended";

const classLabel = (e: Entry) => {
	if (e.kind === "delegated") return "delegated, evidence";
	return isGoalOnlyBinding(e) ? "binding on its goal" : e.class;
};

export const byId = (reg: Register, id: string) =>
	reg.entries.find((e) => e.id === id);

function successorOf(reg: Register, e: Entry): Entry | null {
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

const hasWord = (body: string, word: string) =>
	new RegExp(`(?<![\\w-])${escapeRe(word)}`, "i").test(body);

function matchEntries(reg: Register, a: Artefact): Match {
	const live = inForce(reg);
	const stale: Stale[] = [];
	const unknown: string[] = [];
	for (const id of a.cited) {
		const e = byId(reg, id);
		if (!e) unknown.push(id);
		else if (e.status !== "in-force")
			stale.push({ id, status: e.status, successor: successorOf(reg, e) });
	}
	const governing = governingEntries(reg, a.touches);
	const required = live.filter(
		(e) => governing.includes(e) || e.keys.some((k) => a.keys.includes(k)),
	);
	const advisories: Advisory[] = [];
	for (const [key, synonyms] of Object.entries(reg.keys)) {
		if (a.keys.includes(key) || a.checked.includes(key)) continue;
		const found = [key, ...synonyms].filter((w) => hasWord(a.body, w));
		if (found.length === 0) continue;
		const entries = live.filter(
			(e) => e.keys.includes(key) && !required.includes(e),
		);
		if (entries.length > 0) advisories.push({ key, hits: found, entries });
	}
	return {
		required,
		stale,
		unknown,
		advisories,
		watermark: watermarkLine(reg),
	};
}

const LINE_LABEL = (name: string) =>
	new RegExp(`^\\s*(?:[-*]\\s+)?\\**${name}:\\**\\s*(.*)$`);
const RULINGS_LABEL = LINE_LABEL("Rulings");
const KEYS_LABEL = LINE_LABEL("Keys");
const PATHS_LABEL = LINE_LABEL("Paths");
const ITEM_BREAK = new RegExp(String.raw`,\s*(?=${ID_SOURCE}\b)`);
const HONOURED = new RegExp(String.raw`^(${ID_SOURCE})(?:\s+\((.*)\))?$`);
const DEPARTED = new RegExp(
	String.raw`^(${ID_SOURCE})\s+departed(\s+from\s+its\s+means)?\s+${DASH}\s+(\w+):\s*(\S.*)$`,
);
const NONE = new RegExp(String.raw`^none\s+${DASH}\s+keys checked:(.*)$`, "i");

const listOf = (value: string) =>
	value
		.split(",")
		.map((s) => s.trim().replace(/^`|`$/g, ""))
		.filter(Boolean);

const labelled = (text: string, label: RegExp): string[] =>
	withoutFences(text)
		.split("\n")
		.flatMap((l) => {
			const m = label.exec(l);
			return m ? [requiredGroup(m, 1, label).trim()] : [];
		});

type Item =
	| { honoured: Honoured }
	| { departed: Departure }
	| { error: string };

function parseItem(item: string): Item {
	const h = HONOURED.exec(item);
	if (h)
		return { honoured: { id: requiredGroup(h, 1, HONOURED), gloss: h[2] } };
	const d = DEPARTED.exec(item);
	if (!d) return { error: `"${item}" is not an entry id, a departure or none` };
	const id = requiredGroup(d, 1, DEPARTED);
	const effect = requiredGroup(d, 3, DEPARTED);
	if (!EFFECTS.includes(effect))
		return {
			error: `${id}'s departure effect "${effect}" is not one of ${EFFECTS.join(", ")}`,
		};
	return {
		departed: {
			id,
			means: d[2] !== undefined,
			effect,
			reason: requiredGroup(d, 4, DEPARTED),
		},
	};
}

function parseRulings(text: string): RulingsLine | null {
	const values = labelled(text, RULINGS_LABEL);
	if (values.length === 0) return null;
	const items: Item[] = [];
	let none: string[] | null = null;
	for (const value of values) {
		const n = NONE.exec(value);
		if (n) none = [...(none ?? []), ...listOf(requiredGroup(n, 1, NONE))];
		else
			items.push(
				...value.split(ITEM_BREAK).map((raw) => parseItem(raw.trim())),
			);
	}
	const line: RulingsLine = {
		honoured: items.flatMap((i) => ("honoured" in i ? [i.honoured] : [])),
		departed: items.flatMap((i) => ("departed" in i ? [i.departed] : [])),
		none,
		errors: items.flatMap((i) => ("error" in i ? [i.error] : [])),
	};
	if (none !== null && (line.honoured.length > 0 || line.departed.length > 0))
		line.errors.push("a Rulings: line that says none names no entry");
	return line;
}

export const parsePathsLine = (text: string): Touch[] =>
	labelled(text, PATHS_LABEL)
		.flatMap(listOf)
		.map((spec) => {
			const { file, heading } = splitPath(spec);
			return { path: file, headings: heading === null ? null : [heading] };
		});

export const parseKeysLine = (text: string): string[] =>
	labelled(text, KEYS_LABEL).flatMap(listOf);

export const buildKeysLine = (keys: Iterable<string>) =>
	`Keys: ${[...keys].join(", ")}`;

export const buildPathsLine = (paths: Iterable<string>) =>
	`Paths: ${[...paths].join(", ")}`;

const citedIn = (line: RulingsLine | null) =>
	line
		? [...line.honoured.map((h) => h.id), ...line.departed.map((d) => d.id)]
		: [];

export const citedIds = (text: string) => citedIn(parseRulings(text));

export const hasRulingsLine = (text: string) => parseRulings(text) !== null;

function parseArtefact(
	text: string,
	touched: readonly Touch[] = [],
): { line: RulingsLine | null; artefact: Artefact } {
	const line = parseRulings(text);
	return {
		line,
		artefact: {
			cited: citedIn(line),
			touches: [...touched, ...parsePathsLine(text)],
			keys: parseKeysLine(text),
			checked: line?.none ?? [],
			body: text,
		},
	};
}

export const describeEntry = (e: Entry) =>
	`${e.id} (${classLabel(e)}${e.keys.length > 0 ? `; keys: ${e.keys.join(", ")}` : ""}${e.governs.length > 0 ? `; governs: ${e.governs.join(", ")}` : ""}) — "${e.statement}" — ${e.source}`;

const unlistedKeys = (reg: Register, keys: readonly string[]) =>
	keys.filter((k) => !(k in reg.keys));

function noneRefusals(reg: Register, checked: readonly string[]): string[] {
	const out = unlistedKeys(reg, checked).map(
		(k) => `key ${k} is not in ${KEYS_REL}`,
	);
	if (checked.length === 0 && Object.keys(reg.keys).length > 0)
		out.push(`none names the keys it checked, from ${KEYS_REL}`);
	return out;
}

const staleRefusals = (m: Match) =>
	m.stale.map(
		(s) =>
			`${s.id} is ${s.status}; ${s.successor ? `cite its successor ${describeEntry(s.successor)}` : "no in-force entry succeeds it"}`,
	);

function departureRefusal(e: Entry | undefined, d: Departure): string | null {
	if (e?.class !== "binding") return null;
	if (!isGoalOnlyBinding(e))
		return `${d.id} binds fully, means included, so it cannot be departed from: the only route past it is a round asking the founder to reverse it`;
	if (d.means) return null;
	return `${d.id} binds on the goal, limit or preference it settles: depart from its means as \`${d.id} departed from its means — ${d.effect}: <reason>\`, the reason naming the goal it keeps; its goal is departed from only through a round asking the founder to reverse it`;
}

function lineRefusals(reg: Register, line: RulingsLine, m: Match): string[] {
	const out = [...line.errors];
	const named = new Set(citedIn(line));
	for (const e of m.required.filter((r) => !named.has(r.id)))
		out.push(`it leaves out ${describeEntry(e)}`);
	out.push(...staleRefusals(m));
	for (const id of m.unknown) out.push(`${id} is not in the register`);
	for (const d of line.departed) {
		const refusal = departureRefusal(byId(reg, d.id), d);
		if (refusal) out.push(refusal);
	}
	if (line.none !== null) out.push(...noneRefusals(reg, line.none));
	return out;
}

const GRAMMAR =
	"Write it as `Rulings: <id>[, <id>…]`, a departure from an evidence entry as `<id> departed — superseded|modified|distinguished: <reason>`, a departure from the means of an entry binding on its goal as `<id> departed from its means — <effect>: <reason>`, or `Rulings: none — keys checked: <key>[, <key>…]`; declare keys on a `Keys:` line and governed paths on a `Paths:` line. An <id> is " +
	ID_FORM +
	".";

function verdictBeforeMatch(reg: Register): Verdict | null {
	if (isInert(reg)) return { refusals: [], advisories: [], match: null };
	if (reg.faults.length > 0)
		return {
			refusals: reg.faults.map((f) => `the register is malformed: ${f}`),
			advisories: [],
			match: null,
		};
	return null;
}

function describeIds({ key, entries }: Advisory): string {
	const shown = entries
		.slice(0, MAX_ADVISED_IDS)
		.map((e) => e.id)
		.join(", ");
	const rest = entries.length - MAX_ADVISED_IDS;
	return rest > 0
		? `${shown} and ${rest} more under key ${key} in ${REGISTER_REL}`
		: shown;
}

export function keysToDeclare(reg: Register, body: string): string[] {
	const { artefact } = parseArtefact(body);
	const advised = matchEntries(reg, artefact).advisories.map((a) => a.key);
	return [
		...new Set([...artefact.keys.filter((k) => k in reg.keys), ...advised]),
	];
}

export const dropKeysLines = (body: string) =>
	body
		.split("\n")
		.filter((l) => !KEYS_LABEL.test(l))
		.join("\n");

export const requiredFor = (reg: Register, body: string): Entry[] =>
	matchEntries(reg, parseArtefact(body).artefact).required;

export function filingVerdict(reg: Register, body: string): Verdict {
	const early = verdictBeforeMatch(reg);
	if (early) return early;
	const { line, artefact } = parseArtefact(body);
	const m = matchEntries(reg, artefact);
	const advisories = m.advisories.map(
		(a) =>
			`the body says ${a.hits.map((h) => `"${h}"`).join(", ")} but declares no key ${a.key}; if it is on that subject, declare it and name ${describeIds(a)}`,
	);
	const keyRefusals = unlistedKeys(reg, artefact.keys).map(
		(k) => `key ${k} on the Keys: line is not in ${KEYS_REL}`,
	);
	const refusals =
		line === null
			? [`the body carries no \`Rulings:\` line. ${GRAMMAR}`]
			: lineRefusals(reg, line, m);
	return { refusals: [...keyRefusals, ...refusals], advisories, match: m };
}

export function commitVerdict(
	reg: Register,
	touched: readonly Touch[],
	message: string,
): Verdict {
	const early = verdictBeforeMatch(reg);
	if (early) return early;
	const line = parseRulings(message);
	const m = matchEntries(reg, {
		cited: citedIn(line),
		touches: [...touched],
		keys: [],
		checked: [],
		body: "",
	});
	m.advisories = [];
	if (m.required.length === 0)
		return { refusals: staleRefusals(m), advisories: [], match: m };
	if (line === null)
		return {
			refusals: [
				`it touches a governed path, and its message carries no \`Rulings:\` trailer naming ${m.required.map((e) => e.id).join(", ")}`,
			],
			advisories: [],
			match: m,
		};
	return { refusals: lineRefusals(reg, line, m), advisories: [], match: m };
}

const entriesNamed = (reg: Register, ids: readonly string[]): Entry[] =>
	[...new Set(ids)].flatMap((id) => {
		const e = byId(reg, id);
		return e ? [e] : [];
	});

export function closeAdvice(
	reg: Register,
	issueBody: string,
	comment: string,
): string | null {
	const early = verdictBeforeMatch(reg);
	if (early?.refusals.length === 0) return null;
	if (early)
		return `This close was not checked against the rulings register:\n${early.refusals.map((f) => `  ${f}`).join("\n")}\n`;
	const { artefact } = parseArtefact(`${issueBody}\n${comment}`);
	const m = matchEntries(reg, artefact);
	const cited = entriesNamed(reg, artefact.cited).filter(
		(e) => e.status === "in-force",
	);
	const listed = [...new Set([...m.required, ...cited])];
	if (listed.length === 0) return null;
	return `Rulings in force on this ticket's keys and paths — check the close text does not contradict, narrow or carve an exception out of a binding one, or, for one binding on its goal, out of the goal it settles (advice):\n${listed.map((e) => `  ${describeEntry(e)}`).join("\n")}\n${m.watermark ? `${m.watermark}\n` : ""}`;
}

export function reviewEntries(
	reg: Register,
	touched: readonly Touch[],
	messages: string,
): { entries: Entry[]; departed: Departure[] } {
	const line = parseRulings(messages);
	const cited = citedIn(line);
	const m = matchEntries(reg, {
		cited,
		touches: [...touched],
		keys: [],
		checked: [],
		body: "",
	});
	return {
		entries: [...new Set([...m.required, ...entriesNamed(reg, cited)])],
		departed: line?.departed ?? [],
	};
}

const compactEntry = (e: Entry) =>
	`${e.id} (${classLabel(e)}) — "${e.statement}"`;

export function renderInForce(reg: Register): {
	text: string;
	count: number;
	tokens: number;
	oversize: boolean;
} {
	const rulings = inForce(reg).filter((e) => e.kind === "ruling");
	const lines = [
		`The rulings register holds ${rulings.length} in-force ruling(s):`,
		...rulings.map((e) => `  ${compactEntry(e)}`),
		watermarkLine(reg),
		unsweptSearch(reg),
	].filter((l) => l !== null);
	const text = `${lines.join("\n")}\n`;
	const tokens = Math.ceil(text.length / CHARS_PER_TOKEN);
	return {
		text,
		count: rulings.length,
		tokens,
		oversize: tokens > OVERSIZE_TOKENS,
	};
}
