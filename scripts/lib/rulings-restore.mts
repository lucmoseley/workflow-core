import path from "node:path";
import { writeFileAtomic } from "./atomic-write.js";
import { dataOrThrow, readJson, readText } from "./file-read.js";
import { gitOutcome } from "./git.js";
import { isObject } from "./json-shape.mts";
import { parseJsonl } from "./jsonl.js";
import { digestOf } from "./rulings.mts";
import {
	idOf,
	isCut,
	migrateRow,
	type Row,
	renderRows,
	repairGoverns,
	strings,
} from "./rulings-cut.mts";
import {
	asPair,
	asVerdict,
	isLater,
	type Pair,
	promptDigest,
	RESTORE_PROMPT,
	subjectGroups,
	type Verdict,
} from "./rulings-cut-judge.mts";
import { pathPorts } from "./rulings-cut-run.mts";
import { KEYS_REL, REGISTER_REL } from "./rulings-paths.mts";

// guess, workflow-core#8352: ten ids name a gap without flooding the terminal
const SHOWN_IDS = 10;

function rowsOf(text: string, where: string): Row[] {
	const parsed = parseJsonl(text);
	if (parsed.bad.length > 0 || parsed.torn)
		throw new Error(
			`the register at ${where} has unreadable line(s) ${parsed.bad.join(", ")}: repair it before restoring`,
		);
	return parsed.rows;
}

function cutRemovals(
	before: string,
	after: string,
	current: string,
	cut: string,
): Row[] {
	const held = [...rowsOf(after, cut), ...rowsOf(current, "HEAD's tree")];
	const present = new Set([
		...held.map(idOf).filter(Boolean),
		...held.flatMap((r) => strings(r.supersedes)),
	]);
	return rowsOf(before, `${cut}^`)
		.filter(
			(r) =>
				idOf(r) &&
				r.wordsKind === "accepted-option" &&
				!isCut(r) &&
				!present.has(idOf(r)),
		)
		.map(migrateRow);
}

const takesPoint = (v: Verdict | undefined): v is Verdict =>
	!!v?.keep && v.point.trim() !== "";

export const restoreIds = (verdicts: ReadonlyMap<string, Verdict>) =>
	new Set([...verdicts.values()].filter(takesPoint).map((v) => v.id));

export function bothReadersClear(
	verdicts: ReadonlyMap<string, Verdict>,
	grades: readonly Row[],
): Map<string, Verdict> {
	const byId = new Map<string, Map<string, unknown>>();
	for (const g of grades) {
		if (typeof g.id !== "string" || typeof g.reader !== "string") continue;
		const seen = byId.get(g.id) ?? new Map<string, unknown>();
		seen.set(g.reader, g.grade);
		byId.set(g.id, seen);
	}
	const agreed = (id: string) => {
		const seen = [...(byId.get(id)?.values() ?? [])];
		return seen.length >= 2 && seen.every((g) => g === "clear"); // ruling:R8352-2
	};
	return new Map(
		[...verdicts].map(([id, v]) => [id, { ...v, keep: v.keep && agreed(id) }]),
	);
}

export const gateBar = (
	sampled: number,
	fullBar: number,
	fullSample: number,
) =>
	sampled >= fullSample
		? fullBar
		: Math.max(1, Math.ceil((fullBar * sampled) / fullSample));

const GRADES = ["clear", "borderline", "no"] as const;
type Grade = (typeof GRADES)[number];

const isGrade = (g: unknown): g is Grade =>
	(GRADES as readonly unknown[]).includes(g);

export function gradeRefusal(rows: readonly Row[]): string | null {
	const bad = rows.filter(
		(g) =>
			typeof g.id !== "string" ||
			typeof g.reader !== "string" ||
			!isGrade(g.grade),
	);
	if (bad.length === 0) return null;
	return `${bad.length} grade row(s) are not {id, reader, grade} with a grade of ${GRADES.join(", ")} (${bad
		.slice(0, SHOWN_IDS)
		.map((g) => JSON.stringify(g))
		.join(", ")})`;
}

export interface KeyRow {
	sid: string;
	id: string;
}

// guess, workflow-core#8358
const TAG_HEX = 4;

export function blindKey(ids: readonly string[], prefix: string): KeyRow[] {
	const tag = digestOf(ids.join("\n")).slice(0, TAG_HEX);
	return ids.map((id, i) => ({ sid: `${prefix}${i + 1}-${tag}`, id }));
}

const STAKE_CLAUSE =
	'"A yes to an option that takes a point on a trade-off the round states in terms the founder can observe (cost, time, alerts, risk, what users see) earns a rulings-register entry, written as the point he took with no code in it; a yes to a mechanism whose round shows no such trade-off earns none."'; // ruling:R8209-1
const STAKE_READING =
	'an entry passes only where the round states an observable cost or gain (cost, time, alerts, risk, what users see) for the option he chose AND for at least one rival. A bare "risk" or "simpler" with no concrete other side fails. So does a trade-off the reader has to infer.'; // ruling:R8353-1

export const readerBrief = (prefix: string) =>
	`You grade entries of a project's rulings register. Read the entry file named in your prompt in full. Each entry block starts \`--- Entry ${prefix}<n>-<tag> (<date>) ---\`, gives the entry's Statement and Source, then the round (the issue thread where the founder was asked a question and said yes to an option). Read nothing else: open no other file in that directory.

The test:
- Clause: ${STAKE_CLAUSE}
- Reading: ${STAKE_READING}

Grade each: \`clear\` (the round plainly states an observable stake on both the chosen option and a rival), \`borderline\` (arguable: one side thin, vague or inferred), or \`no\` (no stated observable trade-off; a mechanism choice). Append one line per entry to your Artefact as you go: \`${prefix}<n>-<tag> | clear|borderline|no | one-sentence reason\`, the id written as its entry's header gives it. End with \`clear <n> / borderline <n> / no <n>\`. Edit nothing else. Return the tally line only.
`;

const SID = /^[A-Z]+\d+(?:-[0-9a-f]+)?$/;

function gradeLine(line: string): { sid: string; grade: string } | null {
	const [sid = "", grade, reason] = line.split("|").map((p) => p.trim());
	return SID.test(sid) && grade !== undefined && reason !== undefined
		? { sid, grade }
		: null;
}

interface Artefact {
	reader: string;
	file: string;
	text: string;
}

interface GradeRow {
	id: string;
	reader: string;
	grade: Grade;
}

function gradeLines(
	ids: ReadonlyMap<string, string>,
	{ file, text }: Artefact,
): { problems: string[]; grades: [string, Grade][] } {
	const problems: string[] = [];
	const grades: [string, Grade][] = [];
	for (const line of text.split("\n")) {
		const parsed = gradeLine(line);
		if (!parsed) continue;
		const { sid, grade } = parsed;
		if (!ids.has(sid)) problems.push(`${file}: ${sid} is not in the key`);
		else if (isGrade(grade)) grades.push([sid, grade]);
		else
			problems.push(
				`${file}: ${sid} is graded "${grade}", not ${GRADES.join(", ")}`,
			);
	}
	return { problems, grades };
}

export function parseGrades(
	key: readonly KeyRow[],
	artefacts: readonly Artefact[],
	least = 2,
): GradeRow[] {
	const ids = new Map(key.map((k) => [k.sid, k.id]));
	const graded = new Map<string, Map<string, Grade>>();
	const problems: string[] = [];
	for (const a of artefacts) {
		const mine = graded.get(a.reader) ?? new Map<string, Grade>();
		graded.set(a.reader, mine);
		const read = gradeLines(ids, a);
		problems.push(...read.problems);
		for (const [sid, grade] of read.grades)
			if (mine.has(sid))
				problems.push(`${a.file}: reader ${a.reader} grades ${sid} twice`);
			else mine.set(sid, grade);
	}
	if (graded.size < least)
		problems.push(`${graded.size} reader(s) named: this needs ${least}`);
	for (const [reader, mine] of graded) {
		const missing = key.filter((k) => !mine.has(k.sid)).map((k) => k.sid);
		if (missing.length > 0)
			problems.push(
				`reader ${reader} grades no ${missing.length} key id(s) (${missing.slice(0, SHOWN_IDS).join(", ")})`,
			);
	}
	if (problems.length > 0) throw new Error(problems.join("\n"));
	return [...graded].flatMap(([reader, mine]) =>
		key.map((k) => ({ id: k.id, reader, grade: mine.get(k.sid) as Grade })),
	);
}

export function restoreVerdicts(rows: readonly Row[]): {
	verdicts: Map<string, Verdict>;
	foreign: string[];
} {
	const digest = promptDigest(RESTORE_PROMPT);
	const verdicts = new Map<string, Verdict>();
	const foreign: string[] = [];
	for (const row of rows) {
		const v = asVerdict(row);
		if (!v) continue;
		if (row.prompt === digest) verdicts.set(v.id, v);
		else foreign.push(v.id);
	}
	return { verdicts, foreign };
}

const setDigest = (ids: ReadonlySet<string>) =>
	digestOf([...ids].sort().join("\n"));

export const pairsComplete = (ids: ReadonlySet<string>, groups: number) => ({
	complete: { restores: setDigest(ids), groups },
});

export function readPairs(
	rows: readonly Row[],
	ids: ReadonlySet<string>,
): Pair[] | null {
	const want = setDigest(ids);
	const done = rows.some(
		(r) => isObject(r.complete) && r.complete.restores === want,
	);
	return done ? rows.flatMap((r) => asPair(r) ?? []) : null;
}

function restoreRow(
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

const normalStatement = (s: unknown) =>
	String(s).trim().replace(/\s+/g, " ").toLowerCase();

const latestFirst = (x: Row, y: Row) => {
	if (isLater(x, y)) return -1;
	return isLater(y, x) ? 1 : 0;
};

function inForceDrops(
	mine: ReadonlyMap<string, Row>,
	inForce: ReadonlySet<string>,
	pairs: readonly Pair[],
): Map<string, Dropped> {
	const dropped = new Map<string, Dropped>();
	for (const p of pairs) {
		const candidate = mine.get(p.a) ?? mine.get(p.b);
		const other = mine.has(p.a) ? p.b : p.a;
		if (!candidate || !inForce.has(other) || dropped.has(idOf(candidate)))
			continue;
		const why = `it contradicts ${other}, in force: ${p.reason}`;
		dropped.set(idOf(candidate), {
			id: idOf(candidate),
			by: "contradiction",
			why,
		});
	}
	return dropped;
}

function pairDrops(
	mine: ReadonlyMap<string, Row>,
	inForce: ReadonlySet<string>,
	pairs: readonly Pair[],
): Map<string, Dropped> {
	const dropped = inForceDrops(mine, inForce, pairs);
	const between = pairs
		.flatMap((p) => {
			const [a, b] = [mine.get(p.a), mine.get(p.b)];
			if (!a || !b) return [];
			const [later, earlier] = isLater(a, b) ? [a, b] : [b, a];
			return [{ later, earlier, reason: p.reason }];
		})
		.sort((x, y) => latestFirst(x.later, y.later));
	for (const { later, earlier, reason } of between) {
		if (dropped.has(idOf(later)) || dropped.has(idOf(earlier))) continue;
		const why = `a later restore, ${idOf(later)}, overturns it: ${reason}`;
		dropped.set(idOf(earlier), { id: idOf(earlier), by: "contradiction", why });
	}
	return dropped;
}

function twinDrops(
	candidates: readonly Row[],
	current: readonly Row[],
	gone: ReadonlySet<string>,
): Dropped[] {
	const said = new Map(
		current.map((r) => [normalStatement(r.statement), idOf(r)]),
	);
	const out: Dropped[] = [];
	for (const r of [...candidates].sort(latestFirst)) {
		if (gone.has(idOf(r))) continue;
		const twin = said.get(normalStatement(r.statement));
		if (twin)
			out.push({ id: idOf(r), by: "twin", why: `${twin} already states it` });
		else said.set(normalStatement(r.statement), idOf(r));
	}
	return out;
}

function screenRestores(
	candidates: readonly Row[],
	current: readonly Row[],
	pairs: readonly Pair[],
): { restored: Row[]; dropped: Dropped[] } {
	const mine = new Map(candidates.map((r) => [idOf(r), r]));
	const dropped = pairDrops(mine, new Set(current.map(idOf)), pairs);
	for (const d of twinDrops(candidates, current, new Set(dropped.keys())))
		dropped.set(d.id, d);
	return {
		restored: candidates.filter((r) => !dropped.has(idOf(r))),
		dropped: [...dropped.values()],
	};
}

interface RestorePlan {
	write: Row[] | null;
	lines: string[];
	refusal: string | null;
}

const shown = (ids: readonly string[]) =>
	`${ids.slice(0, SHOWN_IDS).join(", ")}${ids.length > SHOWN_IDS ? "…" : ""}`;

const refused = (refusal: string, lines: string[] = []): RestorePlan => ({
	write: null,
	lines,
	refusal: `${refusal} Nothing written.`,
});

function inputRefusal(input: {
	removed: readonly Row[];
	verdicts: ReadonlyMap<string, Verdict>;
	foreign: readonly string[];
	pairs: readonly Pair[] | null;
}) {
	if (input.foreign.length > 0)
		return `${input.foreign.length} verdict(s) were not judged under the restore prompt (${shown(input.foreign)}): judge them with restore-judge.`;
	const unjudged = input.removed
		.map(idOf)
		.filter((id) => !input.verdicts.has(id));
	if (unjudged.length > 0)
		return `${unjudged.length} removed entr(ies) have no verdict (${shown(unjudged)}): run restore-judge.`;
	if (!input.pairs)
		return "The pairs file holds no finished restore-contradictions run over these restores: run it until it exits 0.";
	return null;
}

export function planRestore(input: {
	removed: readonly Row[];
	verdicts: ReadonlyMap<string, Verdict>;
	foreign: readonly string[];
	judgeKeeps: number;
	candidates: readonly Row[];
	notes: readonly string[];
	current: readonly Row[];
	pairs: readonly Pair[] | null;
	ceiling: number;
}): RestorePlan {
	const refusal = inputRefusal(input);
	if (refusal || !input.pairs) return refused(refusal ?? "");
	const { restored, dropped } = screenRestores(
		input.candidates,
		input.current,
		input.pairs,
	);
	const by = (k: Dropped["by"]) => dropped.filter((d) => d.by === k).length;
	const lines = [
		`Judged ${input.removed.length} removed entr(ies): the judge kept ${input.judgeKeeps} with a stated trade-off point, both sides quoted from the round.`,
		`${input.candidates.length} graded clear by both readers; ${input.judgeKeeps - input.candidates.length} left out.`,
		...dropped.map((d) => `${d.id} dropped by the ${d.by} check: ${d.why}`),
		`Dropped by the contradiction check: ${by("contradiction")}; by the twin check: ${by("twin")}.`,
	];
	if (restored.length > input.ceiling)
		return refused(
			`${restored.length} restores pass the ceiling of ${input.ceiling}.`,
			lines,
		);
	return {
		write: restored,
		lines: [
			...lines,
			...input.notes,
			`Restored ${restored.length}: ${restored.map(idOf).join(", ") || "none"}.`,
		],
		refusal: null,
	};
}

function showAt(at: string, rev: string): string {
	const r = gitOutcome(["show", `${rev}:${REGISTER_REL}`], [], at);
	if (!r.ok) throw new Error(`reading the register at ${rev} failed: ${r.why}`);
	return r.out;
}

const registerText = (at: string) =>
	dataOrThrow(readText(path.join(at, REGISTER_REL))) ?? "";

export const currentRows = (at: string): Row[] =>
	rowsOf(registerText(at), "HEAD's tree").filter((r) => idOf(r));

export const removedAt = (at: string, cut: string): Row[] =>
	cutRemovals(showAt(at, `${cut}^`), showAt(at, cut), registerText(at), cut);

function keysAt(at: string): Record<string, unknown> {
	const parsed = dataOrThrow(readJson(path.join(at, KEYS_REL)));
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
		if (!takesPoint(v)) return [];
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
		renderRows([...rowsOf(registerText(at), "HEAD's tree"), ...rows]),
	);
}
