import { parseCauseShas } from "./cause-line.js";
import { SHA_SHAPE } from "./git.js";
import { isObject, objectOrThrow, objectsOrThrow } from "./json-shape.mts";
import { malformedAnswerError } from "./outcome-error.js";

// ruled, workflow-core#7947 Q1
export const WINDOW_DAYS = 28;
// guess, workflow-core#7952
const RESCORE_FACTOR = 2;
// guess, workflow-core#8064
const STALE_ROW_DAYS = 7;
const DAY_MS = 86_400_000;

export const DATASET = "docs/data/lapse-check.jsonl";
export const CUTS = "docs/data/cuts.json";

// measured, workflow-core#8064: with the cause line, RED_MAIN and FAULT_WORDING list 31 of workflow-core#7947's 35 escapes
const RED_MAIN =
	/\bred (?:on )?`?main\b|`?\bmain`?(?:'s scheduled (?:full[- ])?suite)? is red\b|\bsuite red\b|\bfail(?:s|ed|ing) on `?main\b|\bred (?:scheduled )?sweep\b|\bsweep (?:is |went )?red\b/i;
const FAULT_WORDING = new RegExp(
	`\\bregress(?:ion|ed|es)\\b|\\b(?:since|landed in) \`?${SHA_SHAPE}\\b`,
	"i",
);
// workflow-core#7947
const NO_ESCAPE = [
	/^Re-?(?:measure|anchor|feed)\b.*\bcensus\b/i,
	/^Unwind\b/i,
	/dropped by the queue lander/i,
	/^Fix the #\d+ review findings/i,
];

export interface ClosedIssue {
	number: number;
	title: string;
	body: string;
	closedAt: string;
	comments: string[];
}
interface Candidate {
	number: number;
	title: string;
	closedAt: string;
	signals: string[];
	causedBy: string[];
}
export interface Verdict {
	escape: boolean;
	founderReaching: boolean;
	outsideVisible: boolean;
}
export interface Cut {
	id: string;
	ticket: number;
	cutAt: string;
	shadowLog: string;
	predictedPer100: number;
	restoredAt: string | null;
}
interface EscapedDefect {
	issue: number;
	causedBy: string[];
	cuts: string[];
	founderReaching: boolean;
	outsideVisible: boolean;
}
const READING_KINDS = ["over-budget", "severe", "rescore", "untraced"] as const;
interface Reading {
	kind: (typeof READING_KINDS)[number];
	cut: string | null;
	act: string;
}
export interface Row {
	date: string;
	window: { start: string; end: string };
	closed: number;
	candidates: number;
	escapes: number;
	founderReaching: number;
	per100: number | null;
	baseline: number;
	budget: number;
	escapeList: EscapedDefect[];
	readings: Reading[];
	verdicts: Record<string, Verdict>;
}
export type Limits = Pick<Row, "baseline" | "budget">;
export interface Window {
	start: string;
	end: string;
	days: string[];
}

export function windowOf(nowMs: number): Window {
	const endMs = Math.floor(nowMs / DAY_MS) * DAY_MS;
	return {
		start: new Date(endMs - WINDOW_DAYS * DAY_MS).toISOString(),
		end: new Date(endMs).toISOString(),
		days: Array.from({ length: WINDOW_DAYS }, (_, i) =>
			new Date(endMs - (WINDOW_DAYS - i) * DAY_MS).toISOString().slice(0, 10),
		),
	};
}

const bodyOf = (v: unknown): string =>
	isObject(v) && typeof v.body === "string" ? v.body : "";

export function parseClosed(v: unknown, what: string): ClosedIssue[] {
	return objectsOrThrow(v, what, {
		number: "number",
		title: "string",
		closedAt: "string",
	}).map((i) => ({
		number: i.number,
		title: i.title,
		closedAt: i.closedAt,
		body: typeof i.body === "string" ? i.body : "",
		comments: Array.isArray(i.comments) ? i.comments.map(bodyOf) : [],
	}));
}

function judgeIssue(issue: ClosedIssue): Candidate | null {
	if (NO_ESCAPE.some((re) => re.test(issue.title))) return null;
	const causedBy = [
		...new Set(
			[issue.body, ...issue.comments].flatMap((t) => parseCauseShas(t)),
		),
	];
	const text = `${issue.title}\n${issue.body}`;
	const signals = [
		...(causedBy.length > 0 ? ["caused-by"] : []),
		...(RED_MAIN.test(text) ? ["red-main"] : []),
		...(FAULT_WORDING.test(text) ? ["wording"] : []),
	];
	return signals.length === 0
		? null
		: {
				number: issue.number,
				title: issue.title,
				closedAt: issue.closedAt,
				signals,
				causedBy,
			};
}

export const filterCandidates = (issues: ClosedIssue[]): Candidate[] =>
	issues
		.flatMap((i) => {
			const c = judgeIssue(i);
			return c === null ? [] : [c];
		})
		.sort((a, b) => a.number - b.number);

export function parseCuts(v: unknown): Cut[] {
	return objectsOrThrow(v, CUTS, {
		id: "string",
		ticket: "number",
		cutAt: "string",
		shadowLog: "string",
		predictedPer100: "number",
	}).map((c) => {
		if (Number.isNaN(Date.parse(c.cutAt)))
			throw malformedAnswerError(`${CUTS}: ${c.id}: cutAt is not a date`);
		return {
			id: c.id,
			ticket: c.ticket,
			cutAt: c.cutAt,
			shadowLog: c.shadowLog,
			predictedPer100: c.predictedPer100,
			restoredAt: typeof c.restoredAt === "string" ? c.restoredAt : null,
		};
	});
}

function parseVerdict(v: unknown, what: string): Verdict {
	const o = objectOrThrow(v, what);
	if (typeof o.escape !== "boolean")
		throw malformedAnswerError(`${what}: field escape is not a boolean`);
	return {
		escape: o.escape,
		founderReaching: o.founderReaching === true,
		outsideVisible: o.outsideVisible === true,
	};
}

export function parseVerdicts(
	v: unknown,
	what: string,
): Record<string, Verdict> {
	return Object.fromEntries(
		Object.entries(objectOrThrow(v, what)).map(([n, x]) => [
			n,
			parseVerdict(x, `${what} #${n}`),
		]),
	);
}

export const shasOfLog = (rows: Record<string, unknown>[]): string[] =>
	rows.flatMap((r) => (typeof r.sha === "string" ? [r.sha.toLowerCase()] : []));

export function mergeVerdicts(
	candidates: Candidate[],
	carried: Record<string, Verdict>,
	given: Record<string, Verdict>,
): { verdicts: Record<string, Verdict>; faults: string[] } {
	const known = new Set(candidates.map((c) => String(c.number)));
	const verdicts: Record<string, Verdict> = {};
	for (const n of known) {
		const v = given[n] ?? carried[n];
		if (v !== undefined) verdicts[n] = v;
	}
	return {
		verdicts,
		faults: [
			...candidates
				.filter((c) => verdicts[String(c.number)] === undefined)
				.map((c) => `#${c.number} is not classified`),
			...Object.keys(given)
				.filter((n) => !known.has(n))
				.map((n) => `#${n} is classified but is no candidate`),
		],
	};
}

const isSameSha = (a: string, b: string) => a.startsWith(b) || b.startsWith(a);

const traceCuts = (causedBy: string[], shadow: Map<string, string[]>) =>
	[...shadow]
		.filter(([, logged]) =>
			causedBy.some((s) => logged.some((l) => isSameSha(s.toLowerCase(), l))),
		)
		.map(([id]) => id);

export const round = (n: number) => Math.round(n * 100) / 100;
const perHundred = (n: number, of: number) => (of === 0 ? 0 : (n / of) * 100);
export const ceilingOf = (row: Limits) => round(row.baseline + row.budget);

function judgeCut(
	cut: Cut,
	escapes: EscapedDefect[],
	closedAts: string[],
): Reading[] {
	const traced = escapes.filter((e) => e.cuts.includes(cut.id));
	const severe = traced.filter((e) => e.outsideVisible);
	const since = Date.parse(cut.cutAt);
	const closedSince = closedAts.filter((at) => Date.parse(at) >= since).length;
	const rate = perHundred(traced.length, closedSince);
	return [
		...(severe.length === 0
			? []
			: [
					{
						kind: "severe" as const,
						cut: cut.id,
						act: `put back ${cut.id} (#${cut.ticket}) at once: hard-to-undo or outside-visible escape ${severe.map((e) => `#${e.issue}`).join(", ")} traces to it`,
					},
				]),
		...(rate > RESCORE_FACTOR * cut.predictedPer100
			? [
					{
						kind: "rescore" as const,
						cut: cut.id,
						act: `re-score ${cut.id} (#${cut.ticket}) at once by the verdict rule (workflow-core#7947): ${traced.length} traced escapes in ${closedSince} closed since the cut, ${round(rate)} per 100 against ${RESCORE_FACTOR} × its predicted ${cut.predictedPer100}`,
					},
				]
			: []),
	];
}

interface RowInput {
	nowMs: number;
	window: Window;
	closedAts: string[];
	candidates: Candidate[];
	verdicts: Record<string, Verdict>;
	cuts: Cut[];
	shadow: Map<string, string[]>;
	untraced: Map<string, string>;
	limits: Limits;
}

function judgeReadings(
	escapes: EscapedDefect[],
	{ closedAts, cuts, limits, untraced }: RowInput,
): Reading[] {
	const active = cuts
		.filter((c) => c.restoredAt === null)
		.sort((a, b) => Date.parse(b.cutAt) - Date.parse(a.cutAt));
	const rate = perHundred(escapes.length, closedAts.length);
	const ceiling = ceilingOf(limits);
	const [latest] = active;
	const over: Reading[] =
		rate <= ceiling
			? []
			: [
					{
						kind: "over-budget",
						cut: latest?.id ?? null,
						act:
							latest === undefined
								? `${round(rate)} per 100 is over the ${ceiling} budget with no cut in force: file a ticket on the cause`
								: `${round(rate)} per 100 is over the ${ceiling} budget: put back ${latest.id} (#${latest.ticket}) (R7947-1)`,
					},
				];
	return [
		...over,
		...active.flatMap((c) => {
			const why = untraced.get(c.id);
			return why === undefined
				? judgeCut(c, escapes, closedAts)
				: [
						{
							kind: "untraced" as const,
							cut: c.id,
							act: `trace ${c.id} (#${c.ticket}) where its shadow log reads: ${why}`,
						},
					];
		}),
	];
}

export function buildRow(input: RowInput): Row {
	const escapes = input.candidates.flatMap((c): EscapedDefect[] => {
		const v = input.verdicts[String(c.number)];
		return v?.escape
			? [
					{
						issue: c.number,
						causedBy: c.causedBy,
						cuts: traceCuts(c.causedBy, input.shadow),
						founderReaching: v.founderReaching,
						outsideVisible: v.outsideVisible,
					},
				]
			: [];
	});
	const closed = input.closedAts.length;
	return {
		date: new Date(input.nowMs).toISOString().slice(0, 10),
		window: { start: input.window.start, end: input.window.end },
		closed,
		candidates: input.candidates.length,
		escapes: escapes.length,
		founderReaching: escapes.filter((e) => e.founderReaching).length,
		per100: closed === 0 ? null : round(perHundred(escapes.length, closed)),
		baseline: input.limits.baseline,
		budget: input.limits.budget,
		escapeList: escapes,
		readings: judgeReadings(escapes, input),
		verdicts: input.verdicts,
	};
}

function readingKindOf(kind: string, what: string): Reading["kind"] {
	const known = READING_KINDS.find((k) => k === kind);
	if (known === undefined)
		throw malformedAnswerError(`${what}: reading kind ${kind} is unknown`);
	return known;
}

export function parseRow(v: unknown, what: string): Row {
	const o = objectOrThrow(v, what, {
		date: "string",
		closed: "number",
		candidates: "number",
		escapes: "number",
		founderReaching: "number",
		baseline: "number",
		budget: "number",
	});
	const window = objectOrThrow(o.window, `${what}: window`, {
		start: "string",
		end: "string",
	});
	return {
		date: o.date,
		window: { start: window.start, end: window.end },
		closed: o.closed,
		candidates: o.candidates,
		escapes: o.escapes,
		founderReaching: o.founderReaching,
		per100: typeof o.per100 === "number" ? o.per100 : null,
		baseline: o.baseline,
		budget: o.budget,
		escapeList: objectsOrThrow(o.escapeList, `${what}: escapeList`, {
			issue: "number",
		}).map((e) => ({
			issue: e.issue,
			causedBy: Array.isArray(e.causedBy) ? e.causedBy.map(String) : [],
			cuts: Array.isArray(e.cuts) ? e.cuts.map(String) : [],
			founderReaching: e.founderReaching === true,
			outsideVisible: e.outsideVisible === true,
		})),
		readings: objectsOrThrow(o.readings, `${what}: readings`, {
			kind: "string",
			act: "string",
		}).map((r) => ({
			kind: readingKindOf(r.kind, what),
			cut: typeof r.cut === "string" ? r.cut : null,
			act: r.act,
		})),
		verdicts: parseVerdicts(o.verdicts ?? {}, `${what}: verdicts`),
	};
}

export function buildCandidatesText(list: {
	window: Window;
	closed: number;
	candidates: Candidate[];
	carried: Record<string, Verdict>;
}): string {
	const fresh = list.candidates.filter(
		(c) => !(String(c.number) in list.carried),
	);
	return [
		`Lapse check, ${list.window.start.slice(0, 10)} → ${list.window.end.slice(0, 10)}: ${list.closed} closed tickets, ${list.candidates.length} candidates, ${fresh.length} not classified by the last weekly row:`,
		"",
		...fresh.map(
			(c) =>
				`- #${c.number} [${c.signals.join(", ")}]${c.causedBy.length === 0 ? "" : ` caused by ${c.causedBy.join(", ")}`} — ${c.title}`,
		),
		"",
	].join("\n");
}

export const buildRowText = (row: Row): string =>
	[
		`Escapes: ${row.escapes} in ${row.closed} closed = ${row.per100 ?? "n/a"} per 100 (baseline ${row.baseline}, budget ${ceilingOf(row)}).`,
		`Founder-reaching: ${row.founderReaching}.`,
		"",
		...row.escapeList.map(
			(e) =>
				`- #${e.issue} — ${e.cuts.length === 0 ? "no cut traced" : `traced to ${e.cuts.join(", ")}`}${e.outsideVisible ? " — hard to undo or outside-visible" : ""}${e.founderReaching ? " — reached the founder" : ""}`,
		),
		"",
		"Readings:",
		...(row.readings.length === 0
			? ["- none: every cut stays"]
			: row.readings.map((r) => `- ${r.kind}: ${r.act}`)),
		"",
	].join("\n");

export function buildMorningLine(row: Row, nowMs: number): string {
	const age = Math.floor((nowMs - Date.parse(row.window.end)) / DAY_MS);
	return `${row.per100 ?? "n/a"} escapes per 100 closed tickets over the ${WINDOW_DAYS} days to ${row.window.end.slice(0, 10)} (${row.escapes} in ${row.closed}), against the ${row.baseline} baseline and the ${ceilingOf(row)} budget; ${row.founderReaching} reached you.${age > STALE_ROW_DAYS ? ` The weekly row is ${age} days old.` : ""}`;
}

export function newestRow(
	rows: unknown[] | undefined,
	what: string,
): Row | null {
	const last = rows?.at(-1);
	return last === undefined ? null : parseRow(last, what);
}
