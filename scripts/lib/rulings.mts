import { createHash } from "node:crypto";
import path from "node:path";
import { readText } from "./file-read.js";
import {
	hasHeading,
	isMarkdown,
	isPathForm,
	parseGoverns,
	splitPath,
	writeGoverns,
} from "./governs-list.mts";
import { isObject, isStrings } from "./json-shape.mts";
import { parseJsonl } from "./jsonl.js";
import { escapeRe, requiredGroup } from "./regex-group.mts";
import {
	buildLineLabel,
	dropDeclarationLines,
	PATHS_LABEL,
	parseKeysLine,
	parseLabelled,
	parseList,
} from "./rulings-lines.mts";
import {
	DATE,
	DELEGATED_REL,
	ID,
	ID_FORM,
	ID_SOURCE,
	KEYS_REL,
	REGISTER_REL,
} from "./rulings-paths.mts";
import { scriptPath } from "./script-path.js";

// guess, workflow-core#8138
const MAX_ADVISED_IDS = 10;
// guess, workflow-core#7736
const DIGEST_HEX = 12;

export const digestOf = (text: string) =>
	createHash("sha256").update(text).digest("hex").slice(0, DIGEST_HEX);

export const REMOVED_FIELDS = ["kind", "class", "status", "supersededBy"];
export const WORDS_KINDS = [
	"founder-words",
	"accepted-option",
	"founder-prose",
];

export const WORDS_RULE =
	"--words names whose value the statement records, never the round's shape: founder-words where his own words in a round's answer or its record give the value; founder-prose where a message of his outside any round gives it, a value a round then priced included; accepted-option only where the value is the option's alone, in none of his words. A ruling joining his value to an accepted option is two entries, one per kind.";
export const BINDING_BAR =
	"Only a binding founder ruling earns an entry: his own words, or an accepted option that settles a house decision; pay a stock accept on an implementation value with --none and its reason, and record a decision he handed you with record-delegated-decision.js."; // ruling:R8117-1
export const PICKS = ["recommended", "deliberate"] as const;
type Pick = (typeof PICKS)[number];

const PICK_SET: ReadonlySet<unknown> = new Set(PICKS);

export const isPick = (v: unknown): v is Pick => PICK_SET.has(v);

export const PICK_RULE =
	"--pick says how he chose an accepted option: recommended where he took the option the round recommended and added no words of his own, which binds only on the goal, limit or preference it settles; deliberate where he took another option or added his own words, which binds fully."; // ruling:R8133-2 ruling:R8133-5
export const ACCEPTS_RULE =
	"--accepts goes on an accepted option that approves a render, page or artefact: the decline rows its question's **Declined:** block cited, or none where the block said none. You judge whether his reply approves: a plain yes approves every question shown since his last reply, a yes with a condition only what it names. The command refuses where he has not replied since the question; the command prints each finding accepted, to list back to him."; // ruling:R8420-1
export const EFFECTS: readonly string[] = [
	"superseded",
	"modified",
	"distinguished",
];
export const DASH = "(?:—|–|--?)";

export interface Entry {
	id: string;
	statement: string;
	wordsKind: string;
	pick?: Pick;
	accepts?: string[]; // ruling:R8394-2
	source: string;
	date: string;
	governs: string[];
	keys: string[];
	supersedes?: string[];
}
type SourceMark = "complete" | string | null;
interface Watermark {
	issues: SourceMark;
}
export interface Register {
	entries: Entry[];
	keys: Record<string, string[]>;
	watermark: Watermark;
	faults: string[];
	uncut: string[];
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
interface Match {
	required: Entry[];
	unknown: string[];
	advisories: Advisory[];
	watermark: string | null;
}
export interface Verdict {
	refusals: string[];
	toName: Entry[];
	toRead: Entry[];
	named: Entry[];
	governing: Entry[];
	watermark: string | null;
}
interface Commit {
	touched: readonly Touch[];
	nearIds: ReadonlySet<string>;
	message: string;
	isShown: (e: Entry) => boolean;
	ledgerIds?: ReadonlySet<string>;
}
interface Trailer {
	line: RulingsLine | null;
	toName: readonly Entry[];
	ledgerIds: ReadonlySet<string>;
}

const NOTHING_SWEPT: Watermark = { issues: null };

const isWords = (v: unknown): v is string[] =>
	isStrings(v) && v.every((x) => x.trim() !== "");

const isText = (v: unknown): v is string =>
	typeof v === "string" && v.trim() !== "";

const isMatching = (v: unknown, re: RegExp) =>
	typeof v === "string" && re.test(v);

const keysOf = (row: Record<string, unknown>) =>
	isWords(row.keys) ? row.keys : [];

type Row = Record<string, unknown>;

const pathless = (governs: readonly string[]) =>
	governs.filter((g) => !isPathForm(g));

type Rule = [(row: Row) => boolean, string | ((row: Row) => string)];

const removedIn = (r: Row) => REMOVED_FIELDS.filter((f) => f in r);

const UNCUT = `which the register no longer holds: every entry is an in-force binding ruling and an overturned one is deleted (workflow-core#8173); cut it with node ${scriptPath("cut-rulings-register.mts")} script`;

const DRAFT_RULES: Rule[] = [
	[
		(r) => removedIn(r).length === 0,
		(r) => `it carries ${removedIn(r).join(", ")}, ${UNCUT}`,
	],
	[(r) => isText(r.statement), "statement must be non-empty text"],
	[(r) => isText(r.source), "source must be non-empty text"],
	[(r) => isMatching(r.date, DATE), "date must be YYYY-MM-DD"],
	[(r) => isWords(r.governs), "governs must be a list of paths"],
	[
		(r) => !isWords(r.governs) || pathless(r.governs).length === 0,
		(r) =>
			pathless(r.governs as string[])
				.map((g) => `governs element ${JSON.stringify(g)} names no path`)
				.join("; "),
	],
	[(r) => isWords(r.keys), "keys must be a list of keys"],
	[
		(r) => WORDS_KINDS.includes(String(r.wordsKind)),
		`wordsKind must be one of ${WORDS_KINDS.join(", ")}`,
	],
	[
		(r) =>
			r.pick === undefined ||
			(r.wordsKind === "accepted-option" && isPick(r.pick)),
		`pick is one of ${PICKS.join(", ")}, and only on an accepted-option ruling`,
	],
	[
		(r) =>
			r.accepts === undefined ||
			(r.wordsKind === "accepted-option" && isWords(r.accepts)),
		"accepts lists the decline rows an approval accepted, and only on an accepted-option ruling",
	],
];

const ENTRY_RULES: Rule[] = [
	[(r) => isMatching(r.id, ID), `id must be ${ID_FORM}`],
	...DRAFT_RULES,
	[
		(r) =>
			r.supersedes === undefined ||
			(isWords(r.supersedes) &&
				r.supersedes.length > 0 &&
				r.supersedes.every((id) => ID.test(id))),
		`supersedes, where present, lists the ids the entry overturned, each ${ID_FORM}`,
	],
];

const faultsOf = (rules: readonly Rule[], row: Row): string[] =>
	rules.flatMap(([holds, said]) =>
		holds(row) ? [] : [typeof said === "string" ? said : said(row)],
	);

export const draftFaults = (row: Row): string[] => faultsOf(DRAFT_RULES, row);

export const isDraftEntry = (row: Row): row is Row & Omit<Entry, "id"> =>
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
	return isMark(w.issues) && Object.keys(w).length === 1
		? { issues: w.issues }
		: null;
}

type ParsedRow =
	| { entry: Entry }
	| { watermark: Watermark }
	| { fault: string; uncut: boolean };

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
					fault: `${at}: the watermark holds only issues, "complete", a YYYY-MM-DD date or null`,
					uncut: isObject(row.watermark) && "ledger" in row.watermark,
				};
	}
	const bad = entryFaults(row, keys);
	if (seen.has(row.id)) bad.push(`id ${String(row.id)} is used twice`);
	if (bad.length > 0 || !isEntry(row, keys))
		return {
			fault: `${at}: ${bad.join("; ")}`,
			uncut: removedIn(row).length > 0,
		};
	return { entry: row };
}

export function parseRegister(
	registerText: string,
	keysText: string,
): Register {
	const { keys, faults } = keysText
		? parseKeys(keysText)
		: { keys: {}, faults: [] };
	const held: { entry: Entry; line: number }[] = [];
	let watermark = NOTHING_SWEPT;
	const seen = new Set<unknown>();
	const uncut: string[] = [];
	const read = parseJsonl(registerText);
	for (const n of read.bad)
		faults.push(`${REGISTER_REL}:${n} is not a JSON object`);
	for (const { row, line } of read.entries) {
		const parsed = parseRow(row, `${REGISTER_REL}:${line}`, keys, seen);
		if ("fault" in parsed) {
			faults.push(parsed.fault);
			if (parsed.uncut) uncut.push(parsed.fault);
		} else if ("watermark" in parsed) watermark = parsed.watermark;
		else {
			seen.add(parsed.entry.id);
			held.push({ entry: parsed.entry, line });
		}
	}
	return { entries: inForce(held, faults), keys, watermark, faults, uncut };
}

function inForce(
	held: readonly { entry: Entry; line: number }[],
	faults: string[],
): Entry[] {
	const overturnedBy = new Map<string, string>();
	for (const { entry } of held)
		for (const id of entry.supersedes ?? []) overturnedBy.set(id, entry.id);
	const entries: Entry[] = [];
	for (const { entry, line } of held) {
		const by = overturnedBy.get(entry.id);
		if (by === undefined) entries.push(entry);
		else
			faults.push(
				`${REGISTER_REL}:${line}: ${entry.id} is superseded by ${by} and must be deleted: in workflow-core, merge origin/main; elsewhere run node ${scriptPath("cut-rulings-register.mts")} script`,
			);
	}
	return entries;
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
	if (!text)
		return {
			entries: [],
			keys: {},
			watermark: NOTHING_SWEPT,
			faults,
			uncut: [],
		};
	const reg = parseRegister(text, readFileOr(root, KEYS_REL, faults));
	return { ...reg, faults: [...faults, ...reg.faults] };
}

export const isInert = (reg: Register) =>
	reg.faults.length === 0 && reg.entries.length === 0;

const sourceMark = (mark: SourceMark, what: string) => {
	if (mark === "complete") return `${what} complete`;
	if (mark === null) return `${what} not swept`;
	return `${what} swept back to ${mark}`;
};

export function watermarkLine(reg: Register): string | null {
	const w = reg.watermark;
	if (w.issues === "complete") return null;
	return `Back-fill incomplete (${sourceMark(w.issues, "closed issues")}): the register may be missing rulings, so a match here is not an all-clear.`;
}

function isGoverning(gov: string, touch: Touch): boolean {
	const { file, heading } = splitPath(gov);
	if (file !== touch.path) return false;
	if (heading === null || touch.headings === null) return true;
	if (!isMarkdown(file)) return true;
	return hasHeading(touch.headings, heading);
}

function headingText(raw: string): string {
	let t = raw.trim();
	while (t.endsWith("#")) t = t.slice(0, -1);
	return t.trim();
}

const HEADING = /^#{1,6}\s(.*)$/;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;

function sectionOfEachRow(rows: readonly string[]): (string | null)[] {
	const section: (string | null)[] = [];
	let current: string | null = null;
	let fence: string | null = null;
	for (const row of rows) {
		const open = FENCE.exec(row)?.[1];
		if (open && (fence === null || open.startsWith(fence)))
			fence = fence === null ? open : null;
		const m = fence === null ? HEADING.exec(row) : null;
		if (m) current = headingText(requiredGroup(m, 1, HEADING));
		section.push(current);
	}
	return section;
}

export function headingsAt(text: string, lines: readonly number[]): string[] {
	const rows = text.split("\n");
	const section = sectionOfEachRow(rows);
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
	reg.entries.filter((e) => isGoverningAny(e, touches));

export const isGoalOnlyBinding = (e: Entry) =>
	e.wordsKind === "accepted-option" && e.pick === "recommended";

const classLabel = (e: Entry) =>
	isGoalOnlyBinding(e) ? "binding on its goal" : "binding";

export const byId = (reg: Register, id: string) =>
	reg.entries.find((e) => e.id === id);

export const isReachable = (e: { governs: string[]; keys: string[] }) =>
	e.governs.length + e.keys.length > 0;

const successorOf = (reg: Register, id: string) =>
	reg.entries.find((e) => e.supersedes?.includes(id)) ?? null;

const hasWord = (body: string, word: string) =>
	new RegExp(`(?<![\\w-])${escapeRe(word)}`, "i").test(body);

function matchEntries(reg: Register, a: Artefact): Match {
	const live = reg.entries;
	const unknown = a.cited.filter((id) => !byId(reg, id));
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
		unknown,
		advisories,
		watermark: watermarkLine(reg),
	};
}

const RULINGS_LABEL = buildLineLabel("Rulings");
const ITEM_BREAK = new RegExp(String.raw`,\s*(?=${ID_SOURCE}\b)`);
const HONOURED = new RegExp(String.raw`^(${ID_SOURCE})(?:\s+\((.*)\))?$`);
const DEPARTED = new RegExp(
	String.raw`^(${ID_SOURCE})\s+departed\s+from\s+its\s+means\s+${DASH}\s+(\w+):\s*(\S.*)$`,
);
const NONE = new RegExp(String.raw`^none\s+${DASH}\s+keys checked:(.*)$`, "i");

const STANDS_LABEL = buildLineLabel("Stands");
const STANDS = new RegExp(String.raw`^(${ID_SOURCE})\s+${DASH}\s+(\S.*)$`);

interface Stand {
	id: string;
	change: string;
}

const isStatedChange = (change: string): boolean =>
	/\p{L}/u.test(change) && change.replace(/[`.!\s]/g, "") !== "<whatchanged>";

export function parseStands(text: string): {
	claims: Stand[];
	malformed: string[];
} {
	const claims: Stand[] = [];
	const malformed: string[] = [];
	for (const value of parseLabelled(text, STANDS_LABEL)) {
		const m = STANDS.exec(value);
		if (m && isStatedChange(requiredGroup(m, 2, STANDS)))
			claims.push({
				id: requiredGroup(m, 1, STANDS),
				change: requiredGroup(m, 2, STANDS),
			});
		else malformed.push(value);
	}
	return { claims, malformed };
}

type Item =
	| { honoured: Honoured }
	| { departed: Departure }
	| { error: string };

function parseItem(item: string): Item {
	const h = HONOURED.exec(item);
	if (h)
		return { honoured: { id: requiredGroup(h, 1, HONOURED), gloss: h[2] } };
	const d = DEPARTED.exec(item);
	if (!d)
		return {
			error: `"${item}" is not an entry id, a departure from its means or none`,
		};
	const id = requiredGroup(d, 1, DEPARTED);
	const effect = requiredGroup(d, 2, DEPARTED);
	if (!EFFECTS.includes(effect))
		return {
			error: `${id}'s departure effect "${effect}" is not one of ${EFFECTS.join(", ")}`,
		};
	return {
		departed: {
			id,
			effect,
			reason: requiredGroup(d, 3, DEPARTED),
		},
	};
}

function parseRulings(text: string): RulingsLine | null {
	const values = parseLabelled(text, RULINGS_LABEL);
	if (values.length === 0) return null;
	const items: Item[] = [];
	let none: string[] | null = null;
	for (const value of values) {
		const n = NONE.exec(value);
		if (n) none = [...(none ?? []), ...parseList(requiredGroup(n, 1, NONE))];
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
	parseLabelled(text, PATHS_LABEL)
		.flatMap((line) => parseGoverns(line, null))
		.map((spec) => {
			const { file, heading } = splitPath(spec);
			return { path: file, headings: heading === null ? null : [heading] };
		});

const citedIn = (line: RulingsLine | null) =>
	line
		? [...line.honoured.map((h) => h.id), ...line.departed.map((d) => d.id)]
		: [];

export const citedIds = (text: string) => citedIn(parseRulings(text));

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
			body: dropDeclarationLines(text),
		},
	};
}

export const describeEntry = (e: Entry) =>
	`${e.id} (${classLabel(e)}${e.keys.length > 0 ? `; keys: ${e.keys.join(", ")}` : ""}${e.governs.length > 0 ? `; governs: ${writeGoverns(e.governs)}` : ""}) — "${e.statement}" — ${e.source}`;

export const describeRule = (e: Entry) =>
	`${e.id} (${classLabel(e)}) — "${e.statement}"`;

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

const supersededRefusal = (id: string, by: Entry) =>
	`${id} was superseded and deleted: name its successor ${describeEntry(by)}`;

const unknownRefusal = (
	reg: Register,
	id: string,
	ledgerIds: ReadonlySet<string>,
) => {
	const by = successorOf(reg, id);
	if (by) return supersededRefusal(id, by);
	return ledgerIds.has(id)
		? `${id} is a delegated decision, held by ${DELEGATED_REL} and bound by its anchors; drop it from the Rulings: trailer, which names register entries only`
		: `${id} is not in the register`;
};

const supersededRefusals = (reg: Register, m: Match) =>
	m.unknown.flatMap((id) => {
		const by = successorOf(reg, id);
		return by ? [supersededRefusal(id, by)] : [];
	});

function departureRefusal(e: Entry | undefined, d: Departure): string | null {
	if (!e) return null;
	return isGoalOnlyBinding(e)
		? null
		: `${d.id} binds fully, means included, so it cannot be departed from: the only route past it is a round asking the founder to reverse it`;
}

function lineRefusals(
	reg: Register,
	line: RulingsLine,
	m: Match,
	{ toName, ledgerIds }: Trailer,
): string[] {
	const out = [...line.errors, ...toName.map((e) => `it leaves out ${e.id}`)];
	for (const id of m.unknown) out.push(unknownRefusal(reg, id, ledgerIds));
	for (const d of line.departed) {
		const refusal = departureRefusal(byId(reg, d.id), d);
		if (refusal) out.push(refusal);
	}
	if (line.none !== null) out.push(...noneRefusals(reg, line.none));
	return out;
}

function verdictBeforeMatch(reg: Register): Verdict | null {
	const none = {
		toName: [],
		toRead: [],
		named: [],
		governing: [],
		watermark: null,
	};
	if (isInert(reg)) return { refusals: [], ...none };
	if (reg.faults.length === 0) return null;
	return { refusals: foldedFaults(reg, "the register is malformed"), ...none };
}

export function foldedFaults(reg: Register, heading: string): string[] {
	const uncut = reg.uncut.length;
	const folded = new Set(reg.uncut);
	const rest = reg.faults
		.filter((f) => !folded.has(f))
		.map((f) => `${heading}: ${f}`);
	if (uncut === 0) return rest;
	return [
		`the register predates its cut to binding rulings (workflow-core#8176): ${uncut} ${uncut === 1 ? "row carries" : "rows carry"} fields it no longer holds. In workflow-core, merge origin/main, which carries the cut register; in an adopter, run the v4.7.0 upgrade walk, whose rulingsCut step cuts it. \`node ${scriptPath("rulings-review.mts")} HEAD\` lists each entry's faults`,
		...rest,
	];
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

export const requiredFor = (reg: Register, body: string): Entry[] =>
	matchEntries(reg, parseArtefact(body).artefact).required;

interface FilingRead {
	refusals: string[];
	advisories: string[];
	entries: Entry[];
	watermark: string | null;
}

export function filingRead(reg: Register, body: string): FilingRead {
	if (isInert(reg))
		return { refusals: [], advisories: [], entries: [], watermark: null };
	const { artefact } = parseArtefact(body);
	const m = matchEntries(reg, artefact);
	const advisories = [
		...foldedFaults(reg, "the rulings register is malformed"),
		...m.advisories.map(
			(a) =>
				`the body says ${a.hits.map((h) => `"${h}"`).join(", ")} but declares no key ${a.key}; if it is on that subject, declare it and read ${describeIds(a)}`,
		),
	];
	const refusals = unlistedKeys(reg, artefact.keys).map(
		(k) => `key ${k} on the Keys: line is not in ${KEYS_REL}`,
	);
	return {
		refusals,
		advisories,
		entries: m.required,
		watermark: m.watermark,
	};
}

function trailerRefusals(reg: Register, m: Match, trailer: Trailer): string[] {
	const { line, toName } = trailer;
	if (m.required.length === 0) return supersededRefusals(reg, m);
	if (line !== null) return lineRefusals(reg, line, m, trailer);
	return toName.length === 0
		? []
		: [
				`it changes or sits beside a line a ruling anchors, and its message carries no \`Rulings:\` trailer naming ${toName.map((e) => e.id).join(", ")}`,
			];
}

export function commitVerdict(
	reg: Register,
	{ touched, nearIds, message, isShown, ledgerIds = new Set() }: Commit,
): Verdict {
	const early = verdictBeforeMatch(reg);
	if (early) return early;
	const line = parseRulings(message);
	const cited = citedIn(line);
	const m = matchEntries(reg, {
		cited,
		touches: [...touched],
		keys: [],
		checked: [],
		body: "",
	});
	const unnamed = m.required.filter((e) => !cited.includes(e.id));
	const toName = unnamed.filter((e) => nearIds.has(e.id));
	return {
		refusals: trailerRefusals(reg, m, { line, toName, ledgerIds }),
		toName,
		toRead: unnamed.filter((e) => !nearIds.has(e.id) && !isShown(e)),
		named: m.required.filter((e) => cited.includes(e.id)),
		governing: m.required,
		watermark: m.watermark,
	};
}

const entriesNamed = (reg: Register, ids: readonly string[]): Entry[] =>
	[...new Set(ids)].flatMap((id) => {
		const e = byId(reg, id);
		return e ? [e] : [];
	});

export function reviewEntries(
	reg: Register,
	touched: readonly Touch[],
	messages: readonly string[],
): { entries: Entry[]; departed: Departure[] } {
	const lines = messages.map(parseRulings);
	const cited = lines.flatMap(citedIn);
	const m = matchEntries(reg, {
		cited,
		touches: [...touched],
		keys: [],
		checked: [],
		body: "",
	});
	return {
		entries: [...new Set([...m.required, ...entriesNamed(reg, cited)])],
		departed: lines.flatMap((l) => l?.departed ?? []),
	};
}
