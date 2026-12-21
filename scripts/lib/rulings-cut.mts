import { parseJsonl } from "./jsonl.js";
import { escapeRe } from "./regex-group.mts";
import {
	hasHeading,
	opensPath,
	REMOVED_FIELDS,
	splitPath,
} from "./rulings.mts";
import { ID_SOURCE } from "./rulings-paths.mts";
import { isJsTestFile } from "./test-kind.mts";

export type Row = Record<string, unknown>;

const DROPPED_FIELDS = [...REMOVED_FIELDS, "confirmed"];
const RETIRED = new Set(["superseded", "reversed"]);
const HIS_OWN = new Set(["founder-words", "founder-prose"]);

interface ScriptCut {
	rows: Row[];
	removed: Map<string, string | null>;
	judge: string[];
}

export const idOf = (row: Row) => (typeof row.id === "string" ? row.id : "");
const isDelegated = (row: Row) => row.kind === "delegated";
const isRetired = (row: Row) => RETIRED.has(String(row.status));
export const isCut = (row: Row) => isDelegated(row) || isRetired(row);

export function migrateRow(row: Row): Row {
	if ("watermark" in row) {
		const w = row.watermark;
		const issues =
			w !== null && typeof w === "object" && "issues" in w ? w.issues : null;
		return { watermark: { issues } };
	}
	const out: Row = {};
	for (const [k, v] of Object.entries(row))
		if (!DROPPED_FIELDS.includes(k)) out[k] = v;
	if (
		row.class === "binding" &&
		row.wordsKind === "accepted-option" &&
		row.pick === undefined
	)
		out.pick = "deliberate"; // ruling:R8176-7
	return out;
}

function liveSuccessor(byId: Map<string, Row>, row: Row): Row | null {
	const seen = new Set([idOf(row)]);
	let at = row;
	while (typeof at.supersededBy === "string") {
		const next = byId.get(at.supersededBy);
		if (!next || seen.has(idOf(next))) return null;
		seen.add(idOf(next));
		if (!isRetired(next)) return isDelegated(next) ? null : next;
		at = next;
	}
	return null;
}

const twinKey = (row: Row) =>
	`${String(row.wordsKind)}\u0000${String(row.statement).trim()}`;

export const strings = (v: unknown): string[] =>
	Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];

export const union = (a: unknown, b: unknown): string[] => [
	...new Set([...strings(a), ...strings(b)]),
];

function mergeTwins(kept: Row[], removed: Map<string, string | null>): Row[] {
	const twins = new Map<string, Row>();
	const out: Row[] = [];
	for (const row of kept) {
		if (!HIS_OWN.has(String(row.wordsKind))) {
			out.push(row);
			continue;
		}
		const twin = twins.get(twinKey(row));
		if (!twin) {
			twins.set(twinKey(row), row);
			out.push(row);
			continue;
		}
		twin.governs = union(twin.governs, row.governs);
		twin.keys = union(twin.keys, row.keys);
		removed.set(idOf(row), idOf(twin));
	}
	return out;
}

export function scriptStage(registerText: string): ScriptCut {
	const rows: Row[] = parseJsonl(registerText).rows;
	const byId = new Map(rows.filter(idOf).map((r) => [idOf(r), r]));
	const removed = new Map<string, string | null>();
	const supersedes = new Map<string, string[]>();
	for (const row of rows.filter((r) => idOf(r) && isCut(r))) {
		const next = isRetired(row) ? liveSuccessor(byId, row) : null;
		removed.set(idOf(row), next ? idOf(next) : null);
		if (next)
			supersedes.set(idOf(next), [
				...(supersedes.get(idOf(next)) ?? []),
				idOf(row),
			]);
	}
	for (const row of rows.filter((r) => idOf(r) && !removed.has(idOf(r))))
		for (const id of strings(row.supersedes))
			if (byId.has(id) && !removed.has(id)) removed.set(id, idOf(row));
	const kept = rows
		.filter((r) => !idOf(r) || !removed.has(idOf(r)))
		.map((r) => {
			const out = migrateRow(r);
			const named = supersedes.get(idOf(r));
			if (named) out.supersedes = union(r.supersedes, named);
			return out;
		});
	const merged = mergeTwins(kept, removed);
	return {
		rows: merged,
		removed,
		judge: merged.filter((r) => r.wordsKind === "accepted-option").map(idOf),
	};
}

export const renderRows = (rows: readonly Row[]) =>
	`${rows.map((r) => JSON.stringify(r)).join("\n")}\n`;

function finalSuccessor(
	removed: ReadonlyMap<string, string | null>,
	id: string,
): string | null {
	const seen = new Set<string>();
	let at: string | null = id;
	while (at !== null && removed.has(at) && !seen.has(at)) {
		seen.add(at);
		at = removed.get(at) ?? null;
	}
	return at !== null && removed.has(at) ? null : at;
}

const ANCHOR_BEFORE = /ruling:$/;
const CITED = String.raw`R[1-9]\d*-[1-9]\d*`;
const ID_AT = new RegExp(`(?<![\\w-])(${CITED})(?![\\w-])`, "g");

interface Rewritten {
	text: string;
	rewritten: number;
	left: { line: number; id: string }[];
}

function dropFromParens(
	line: string,
	start: number,
	end: number,
): string | null {
	const open = line.lastIndexOf("(", start);
	const close = line.indexOf(")", end);
	if (open < 0 || close < 0 || line.slice(open, start).includes(")"))
		return null;
	const inner = line.slice(open + 1, close);
	const parts = inner.split(",").map((p) => p.trim());
	const own = line.slice(start, end);
	if (!parts.every((p) => new RegExp(`^${ID_SOURCE}$`).test(p))) return null;
	const rest = parts.filter((p) => p !== own);
	if (rest.length > 0)
		return `${line.slice(0, open + 1)}${rest.join(", ")}${line.slice(close)}`;
	const before = line.slice(0, open).trimEnd();
	return `${before}${line.slice(close + 1)}`;
}

function dropJsonElement(line: string, start: number, end: number): "" | null {
	const m = /^(\s*)"([^"]*)"(,?)\s*$/.exec(line);
	if (!m || m[2] !== line.slice(start, end)) return null;
	return "";
}

function nextRemoved(
	line: string,
	removed: ReadonlyMap<string, string | null>,
	left: readonly string[],
): RegExpExecArray | undefined {
	return [...line.matchAll(ID_AT)].find((m) => {
		const id = m[1] as string;
		return (
			removed.has(id) &&
			!ANCHOR_BEFORE.test(line.slice(0, m.index)) &&
			!left.includes(id)
		);
	});
}

function dropCitation(line: string, start: number, end: number) {
	return dropFromParens(line, start, end) ?? dropJsonElement(line, start, end);
}

function rewriteOne(
	line: string,
	start: number,
	end: number,
	successor: string | null,
): string | null {
	if (!successor) return dropCitation(line, start, end);
	const already = new RegExp(
		`(?<![\\w-])${escapeRe(successor)}(?![\\w-])`,
	).test(line);
	const dropped = already ? dropCitation(line, start, end) : null;
	return dropped ?? `${line.slice(0, start)}${successor}${line.slice(end)}`;
}

function rewriteLine(
	line: string,
	removed: ReadonlyMap<string, string | null>,
): { line: string | null; rewritten: number; left: string[] } {
	let out = line;
	let rewritten = 0;
	const left: string[] = [];
	for (
		let hit = nextRemoved(out, removed, left);
		hit;
		hit = nextRemoved(out, removed, left)
	) {
		const id = hit[1] as string;
		const start = hit.index;
		const next = rewriteOne(
			out,
			start,
			start + id.length,
			finalSuccessor(removed, id),
		);
		if (next === "") return { line: null, rewritten: rewritten + 1, left };
		if (next === null) {
			left.push(id);
			continue;
		}
		out = next;
		rewritten++;
	}
	return { line: out, rewritten, left };
}

const fixTrailingComma = (lines: string[]): string[] =>
	lines.map((l, i) => {
		const next = lines.slice(i + 1).find((n) => n.trim() !== "");
		return next !== undefined && /^\s*[\]}]/.test(next) && /,\s*$/.test(l)
			? l.replace(/,(\s*)$/, "$1")
			: l;
	});

export function rewriteCitations(
	text: string,
	removed: ReadonlyMap<string, string | null>,
	json = false,
): Rewritten {
	const out: string[] = [];
	const left: Rewritten["left"] = [];
	let rewritten = 0;
	text.split("\n").forEach((raw, i) => {
		const r = rewriteLine(raw, removed);
		rewritten += r.rewritten;
		for (const id of r.left) left.push({ line: i + 1, id });
		if (r.line !== null) out.push(r.line);
	});
	return {
		text: (json ? fixTrailingComma(out) : out).join("\n"),
		rewritten,
		left,
	};
}

export const citesAny = (text: string, ids: ReadonlyMap<string, unknown>) =>
	[...text.matchAll(ID_AT)].some((m) => ids.has(m[1] as string));

const SKIPPED = [
	/(^|\/)fixtures?\//,
	/\.jsonl$/,
	/^\.claude\/rulings\//,
	/\.gz$/,
];

export const isCitationFile = (rel: string) =>
	!SKIPPED.some((re) => re.test(rel));

export const isTestCode = (rel: string) =>
	isJsTestFile(rel) || /(^|\/)[^/]*testkit[^/]*$/.test(rel);

export function citedIds(
	text: string,
	ids: ReadonlyMap<string, unknown>,
): { line: number; id: string }[] {
	return text.split("\n").flatMap((l, i) =>
		[...l.matchAll(ID_AT)]
			.map((m) => m[1] as string)
			.filter(
				(id) => ids.has(id) && !ANCHOR_BEFORE.test(l.slice(0, l.indexOf(id))),
			)
			.map((id) => ({ line: i + 1, id })),
	);
}

export interface PathPorts {
	exists: (rel: string) => boolean;
	headings: (rel: string) => string[] | null;
	renamed: (rel: string) => string | null;
}

function joinSplitHeadings(
	governs: readonly string[],
	ports: PathPorts,
): string[] {
	const out: string[] = [];
	for (const g of governs) {
		const prev = out.at(-1);
		if (
			prev?.includes("#") &&
			!opensPath(g) &&
			!ports.exists(splitPath(g).file)
		)
			out[out.length - 1] = `${prev}, ${g.trim()}`;
		else out.push(g);
	}
	return out;
}

interface Repair {
	id: string;
	from: string[];
	to: string[];
	unresolved: string[];
}

function repairOne(
	g: string,
	ports: PathPorts,
): { to: string; unresolved: boolean } {
	const hash = g.indexOf("#");
	const file = hash < 0 ? g : g.slice(0, hash);
	const rest = hash < 0 ? "" : g.slice(hash);
	const live = ports.exists(file) ? file : ports.renamed(file);
	if (live === null) return { to: g, unresolved: true };
	if (!rest || rest.startsWith("#/") || !/\.md$/i.test(live))
		return { to: `${live}${rest}`, unresolved: false };
	const heading = rest.slice(1);
	const found = ports.headings(live) ?? [];
	if (hasHeading(found, heading))
		return { to: `${live}#${heading}`, unresolved: false };
	return { to: `${live}#${heading}`, unresolved: true };
}

export function repairGoverns(
	rows: readonly Row[],
	ports: PathPorts,
): { rows: Row[]; repairs: Repair[] } {
	const repairs: Repair[] = [];
	const out = rows.map((row) => {
		if (!Array.isArray(row.governs)) return row;
		const from = strings(row.governs);
		const unresolved: string[] = [];
		const to = joinSplitHeadings(from, ports).map((g) => {
			const r = repairOne(g, ports);
			if (r.unresolved) unresolved.push(g);
			return r.to;
		});
		const dedup = [...new Set(to)];
		if (dedup.join("\n") === from.join("\n") && unresolved.length === 0)
			return row;
		repairs.push({ id: idOf(row), from, to: dedup, unresolved });
		return { ...row, governs: dedup };
	});
	return { rows: out, repairs };
}
