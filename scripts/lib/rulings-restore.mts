import path from "node:path";
import { writeFileAtomic } from "./atomic-write.js";
import { gitOutcome } from "./git.js";
import { isObject } from "./json-shape.mts";
import { parseJsonl } from "./jsonl.js";
import {
	isCut,
	migrateRow,
	renderRows,
	repairGoverns,
	strings,
} from "./rulings-cut.mts";
import {
	isLater,
	type Pair,
	subjectGroups,
	type Verdict,
} from "./rulings-cut-judge.mts";
import { pathPorts, readOr } from "./rulings-cut-run.mts";
import { KEYS_REL, REGISTER_REL } from "./rulings-paths.mts";

type Row = Record<string, unknown>;

const idOf = (r: Row) => (typeof r.id === "string" ? r.id : "");
const rowsOf = (text: string): Row[] => parseJsonl(text).rows;

export function cutRemovals(
	before: string,
	after: string,
	current: string,
): Row[] {
	const present = new Set(
		[...rowsOf(after), ...rowsOf(current)].map(idOf).filter(Boolean),
	);
	return rowsOf(before)
		.filter(
			(r) =>
				idOf(r) &&
				r.wordsKind === "accepted-option" &&
				!isCut(r) &&
				!present.has(idOf(r)),
		)
		.map(migrateRow);
}

export const restores = (verdicts: ReadonlyMap<string, Verdict>) =>
	new Set(
		[...verdicts.values()]
			.filter((v) => v.keep && v.point.trim())
			.map((v) => v.id),
	);

export function restoreRow(
	entry: Row,
	v: Verdict,
	keys: Readonly<Record<string, unknown>>,
): { row: Row; unknownKeys: string[] } {
	const all = strings(entry.keys);
	return {
		row: {
			id: entry.id,
			wordsKind: "accepted-option",
			pick: v.pick,
			source: entry.source,
			date: entry.date,
			governs: strings(entry.governs),
			keys: all.filter((k) => k in keys),
			statement: v.point.trim(), // ruling:R8209-1
		},
		unknownKeys: all.filter((k) => !(k in keys)),
	};
}

export function restoreGroups(
	rows: readonly Row[],
	focus: ReadonlySet<string>,
): { subject: string; ids: string[] }[] {
	return subjectGroups(rows).filter((g) => g.ids.some((id) => focus.has(id)));
}

interface Dropped {
	id: string;
	by: "contradiction" | "twin";
	why: string;
}

const sameText = (s: unknown) =>
	String(s).trim().replace(/\s+/g, " ").toLowerCase();

function pairDrops(
	mine: ReadonlyMap<string, Row>,
	inForce: ReadonlySet<string>,
	pairs: readonly Pair[],
): Dropped[] {
	return pairs.flatMap((p): Dropped[] => {
		const [a, b] = [mine.get(p.a), mine.get(p.b)];
		if (a && b) {
			const [later, earlier] = isLater(a, b) ? [a, b] : [b, a];
			const why = `a later restore, ${idOf(later)}, overturns it: ${p.reason}`;
			return [{ id: idOf(earlier), by: "contradiction", why }];
		}
		const candidate = a ?? b;
		const other = a ? p.b : p.a;
		if (!candidate || !inForce.has(other)) return [];
		const why = `it contradicts ${other}, in force: ${p.reason}`;
		return [{ id: idOf(candidate), by: "contradiction", why }];
	});
}

const latestFirst = (x: Row, y: Row) => {
	if (isLater(x, y)) return -1;
	return isLater(y, x) ? 1 : 0;
};

function twinDrops(
	candidates: readonly Row[],
	current: readonly Row[],
	gone: ReadonlySet<string>,
): Dropped[] {
	const said = new Map(current.map((r) => [sameText(r.statement), idOf(r)]));
	const out: Dropped[] = [];
	for (const r of [...candidates].sort(latestFirst)) {
		if (gone.has(idOf(r))) continue;
		const twin = said.get(sameText(r.statement));
		if (twin)
			out.push({ id: idOf(r), by: "twin", why: `${twin} already states it` });
		else said.set(sameText(r.statement), idOf(r));
	}
	return out;
}

export function screenRestores(
	candidates: readonly Row[],
	current: readonly Row[],
	pairs: readonly Pair[],
): { restored: Row[]; dropped: Dropped[] } {
	const mine = new Map(candidates.map((r) => [idOf(r), r]));
	const dropped = new Map<string, Dropped>();
	for (const d of pairDrops(mine, new Set(current.map(idOf)), pairs))
		if (!dropped.has(d.id)) dropped.set(d.id, d);
	for (const d of twinDrops(candidates, current, new Set(dropped.keys())))
		dropped.set(d.id, d);
	return {
		restored: candidates.filter((r) => !dropped.has(idOf(r))),
		dropped: [...dropped.values()],
	};
}

function showAt(at: string, rev: string): string {
	const r = gitOutcome(["show", `${rev}:${REGISTER_REL}`], [], at);
	if (!r.ok) throw new Error(`reading the register at ${rev} failed: ${r.why}`);
	return r.out;
}

export const currentRows = (at: string): Row[] =>
	rowsOf(readOr(path.join(at, REGISTER_REL)) ?? "");

export const removedAt = (at: string, cut: string): Row[] =>
	cutRemovals(
		showAt(at, `${cut}^`),
		showAt(at, cut),
		readOr(path.join(at, REGISTER_REL)) ?? "",
	);

function keysAt(at: string): Record<string, unknown> {
	const parsed: unknown = JSON.parse(readOr(path.join(at, KEYS_REL)) ?? "{}");
	return isObject(parsed) ? parsed : {};
}

export function candidatesAt(
	at: string,
	removed: readonly Row[],
	verdicts: ReadonlyMap<string, Verdict>,
): { rows: Row[]; notes: string[] } {
	const keys = keysAt(at);
	const notes: string[] = [];
	const built = removed.flatMap((entry) => {
		const v = verdicts.get(idOf(entry));
		if (!v?.keep || !v.point.trim()) return [];
		const { row, unknownKeys } = restoreRow(entry, v, keys);
		for (const k of unknownKeys)
			notes.push(
				`${idOf(row)}: key ${k} is no longer in ${KEYS_REL}; left off`,
			);
		return [row];
	});
	const { rows, repairs } = repairGoverns(built, pathPorts(at));
	for (const r of repairs)
		for (const g of r.unresolved)
			notes.push(`${r.id}: governs ${g} names no file or heading in this tree`);
	return { rows, notes };
}

export function writeRestores(at: string, rows: readonly Row[]): void {
	writeFileAtomic(
		path.join(at, REGISTER_REL),
		renderRows([...currentRows(at), ...rows]),
	);
}
