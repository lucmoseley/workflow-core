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

export function screenRestores(
	candidates: readonly Row[],
	current: readonly Row[],
	pairs: readonly Pair[],
): { restored: Row[]; dropped: Dropped[] } {
	const mine = new Map(candidates.map((r) => [idOf(r), r]));
	const inForce = new Map(current.map((r) => [idOf(r), r]));
	const dropped = new Map<string, Dropped>();
	const drop = (d: Dropped) => {
		if (!dropped.has(d.id)) dropped.set(d.id, d);
	};
	for (const p of pairs) {
		const [a, b] = [mine.get(p.a), mine.get(p.b)];
		if (a && b) {
			const [later, earlier] = isLater(a, b) ? [a, b] : [b, a];
			drop({
				id: idOf(earlier),
				by: "contradiction",
				why: `a later restore, ${idOf(later)}, overturns it: ${p.reason}`,
			});
			continue;
		}
		const candidate = a ?? b;
		const other = a ? p.b : p.a;
		if (candidate && inForce.has(other))
			drop({
				id: idOf(candidate),
				by: "contradiction",
				why: `it contradicts ${other}, in force: ${p.reason}`,
			});
	}
	const said = new Map(current.map((r) => [sameText(r.statement), idOf(r)]));
	const latestFirst = [...candidates].sort((x, y) =>
		isLater(x, y) ? -1 : isLater(y, x) ? 1 : 0,
	);
	for (const r of latestFirst) {
		if (dropped.has(idOf(r))) continue;
		const twin = said.get(sameText(r.statement));
		if (twin) {
			drop({ id: idOf(r), by: "twin", why: `${twin} already states it` });
			continue;
		}
		said.set(sameText(r.statement), idOf(r));
	}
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
