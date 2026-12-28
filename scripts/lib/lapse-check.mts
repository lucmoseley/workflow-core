import { parseCauseShas } from "./cause-line.js";
import type { ClosedIssue, Window } from "./closed-issues.mts";
import { SHA_SHAPE } from "./git.js";
import { objectOrThrow, objectsOrThrow, oneOf } from "./json-shape.mts";
import { malformedAnswerError } from "./outcome-error.js";
import { CORE_REPO } from "./plugin-repos.mts";
import { sum } from "./throughput-readout.js";

// ruled, #7947 Q1
export const WINDOW_DAYS = 28;
// guess, #8626
export const LONG_RUN_DAYS = 91;
// measured, #8626: exact Poisson at base 1.3 and limit 4.3, 5% false alarm, 80% power
export const POOL_UNDER = 184;
export const POOL = "pool";
const BUG_LABEL = "bug";
// guess, #7952
const RESCORE_FACTOR = 2;
// guess, #8064
const STALE_ROW_DAYS = 7;
const DAY_MS = 86_400_000;

export const DATASET = "docs/data/lapse-check.jsonl";
export const CUTS = "docs/data/cuts.json";

// measured, #8064: with the cause line, RED_MAIN and FAULT_WORDING list 31 of #7947's 35 escapes
const RED_MAIN =
	/\bred (?:on )?`?main\b|`?\bmain`?(?:'s scheduled (?:full[- ])?suite)? is red\b|\bsuite red\b|\bfail(?:s|ed|ing) on `?main\b|\bred (?:scheduled )?sweep\b|\bsweep (?:is |went )?red\b/i;
const FAULT_WORDING = new RegExp(
	`\\bregress(?:ion|ed|es)\\b|\\b(?:since|landed in) \`?${SHA_SHAPE}\\b`,
	"i",
);
// #7947
const NO_ESCAPE = [
	/^Re-?(?:measure|anchor|feed)\b.*\bcensus\b/i,
	/^Unwind\b/i,
	/dropped by the queue lander/i,
	/^Fix the #\d+ review findings/i,
];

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
const STANDINGS = ["own", "pooled", "pool"] as const;
interface LongRun {
	closed: number;
	escapes: number;
}
export interface Row {
	repo: string;
	standing: (typeof STANDINGS)[number];
	date: string;
	window: { start: string; end: string };
	closed: number;
	candidates: number;
	escapes: number;
	founderReaching: number;
	per100: number | null;
	bugs: number | null;
	longRun: LongRun | null;
	baseline: number | null;
	budget: number;
	escapeList: EscapedDefect[];
	readings: Reading[];
	verdicts: Record<string, Verdict>;
}
export interface Limits {
	baseline: number;
	budget: number;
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
export const rateOf = ({ closed, escapes }: LongRun): number | null =>
	closed === 0 ? null : round(perHundred(escapes, closed));
export const countBugs = (issues: ClosedIssue[]): number =>
	issues.filter((i) => i.labels.includes(BUG_LABEL)).length;

const isRateRow = (row: Row, repo: string) =>
	row.repo === repo && row.closed > 0;

export const firstReading = (rows: Row[], repo: string): LongRun | null =>
	rows.find((r) => isRateRow(r, repo)) ?? null;

export const carriedVerdicts = (
	rows: Row[],
	repo: string,
): Record<string, Verdict> =>
	Object.assign(
		{},
		...rows.filter((r) => r.repo === repo).map((r) => r.verdicts),
	);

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
						act: `re-score ${cut.id} (#${cut.ticket}) at once by the verdict rule (#7947): ${traced.length} traced escapes in ${closedSince} closed since the cut, ${round(rate)} per 100 against ${RESCORE_FACTOR} × its predicted ${cut.predictedPer100}`,
					},
				]
			: []),
	];
}

const newestActive = (cuts: Cut[]): Cut[] =>
	cuts
		.filter((c) => c.restoredAt === null)
		.sort((a, b) => Date.parse(b.cutAt) - Date.parse(a.cutAt));

function judgeOver(
	repo: string,
	count: LongRun,
	{
		cuts,
		baseline,
		budget,
	}: { cuts: Cut[] } & Pick<Row, "baseline" | "budget">,
): Reading[] {
	if (baseline === null) return [];
	const rate = perHundred(count.escapes, count.closed);
	const ceiling = ceilingOf({ baseline, budget });
	if (rate <= ceiling) return [];
	const [latest] = newestActive(cuts);
	const said = `${repo === CORE_REPO ? "" : `${repo}: `}${round(rate)} per 100 is over the ${ceiling} budget`;
	return [
		{
			kind: "over-budget",
			cut: latest?.id ?? null,
			act:
				latest === undefined
					? `${said} with no cut in force: file a ticket on the cause`
					: `${said}: put back ${latest.id} (#${latest.ticket}) (R7947-1)`,
		},
	];
}

interface RowInput {
	repo: string;
	standing: "own" | "pooled";
	bugs: number;
	longRun: LongRun | null;
	nowMs: number;
	window: Window;
	closedAts: string[];
	candidates: Candidate[];
	verdicts: Record<string, Verdict>;
	cuts: Cut[];
	shadow: Map<string, string[]>;
	untraced: Map<string, string>;
	limits: Pick<Row, "baseline" | "budget">;
}

function judgeReadings(
	escapes: EscapedDefect[],
	{ repo, standing, closedAts, cuts, limits, untraced }: RowInput,
): Reading[] {
	const over =
		standing === "pooled"
			? []
			: judgeOver(
					repo,
					{ closed: closedAts.length, escapes: escapes.length },
					{ cuts, ...limits },
				);
	if (repo !== CORE_REPO) return over;
	return [
		...over,
		...newestActive(cuts).flatMap((c) => {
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
		repo: input.repo,
		standing: input.standing,
		date: new Date(input.nowMs).toISOString().slice(0, 10),
		window: { start: input.window.start, end: input.window.end },
		closed,
		candidates: input.candidates.length,
		escapes: escapes.length,
		founderReaching: escapes.filter((e) => e.founderReaching).length,
		per100: rateOf({ closed, escapes: escapes.length }),
		bugs: input.bugs,
		longRun: input.longRun,
		baseline: input.limits.baseline,
		budget: input.limits.budget,
		escapeList: escapes,
		readings: judgeReadings(escapes, input),
		verdicts: input.verdicts,
	};
}

const sumRuns = (runs: (LongRun | null)[]): LongRun => ({
	closed: sum(runs.map((r) => r?.closed ?? 0)),
	escapes: sum(runs.map((r) => r?.escapes ?? 0)),
});

export function buildPoolRow(
	members: Row[],
	past: Row[],
	{ cuts, budget }: { cuts: Cut[]; budget: number },
): Row | null {
	const [first] = members;
	if (first === undefined) return null;
	const count = sumRuns(members);
	const firsts = members.map((m) => firstReading([...past, m], m.repo)); // ruling:R8637-2
	const baseline = rateOf(sumRuns(firsts));
	return {
		repo: POOL,
		standing: "pool",
		date: first.date,
		window: first.window,
		closed: count.closed,
		candidates: sum(members.map((m) => m.candidates)),
		escapes: count.escapes,
		founderReaching: sum(members.map((m) => m.founderReaching)),
		per100: rateOf(count),
		bugs: sum(members.map((m) => m.bugs ?? 0)),
		longRun: sumRuns(members.map((m) => m.longRun)),
		baseline,
		budget,
		escapeList: [],
		readings: judgeOver(
			`pool of ${members.map((m) => m.repo).join(", ")}`,
			count,
			{
				cuts,
				baseline,
				budget,
			},
		),
		verdicts: {},
	};
}

function parseRow(v: unknown, what: string): Row {
	const o = objectOrThrow(v, what, {
		date: "string",
		closed: "number",
		candidates: "number",
		escapes: "number",
		founderReaching: "number",
		budget: "number",
		repo: "string",
	});
	const window = objectOrThrow(o.window, `${what}: window`, {
		start: "string",
		end: "string",
	});
	const longRun =
		o.longRun === null || o.longRun === undefined
			? null
			: objectOrThrow(o.longRun, `${what}: longRun`, {
					closed: "number",
					escapes: "number",
				});
	return {
		repo: o.repo,
		standing: oneOf(STANDINGS, o.standing, `${what}: standing`),
		date: o.date,
		window: { start: window.start, end: window.end },
		closed: o.closed,
		candidates: o.candidates,
		escapes: o.escapes,
		founderReaching: o.founderReaching,
		per100: typeof o.per100 === "number" ? o.per100 : null,
		bugs: typeof o.bugs === "number" ? o.bugs : null,
		longRun:
			longRun === null
				? null
				: { closed: longRun.closed, escapes: longRun.escapes },
		baseline: typeof o.baseline === "number" ? o.baseline : null,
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
			kind: oneOf(READING_KINDS, r.kind, `${what}: reading kind`),
			cut: typeof r.cut === "string" ? r.cut : null,
			act: r.act,
		})),
		verdicts: parseVerdicts(o.verdicts ?? {}, `${what}: verdicts`),
	};
}

export const parseRows = (rows: unknown[] | undefined, what: string): Row[] =>
	(rows ?? []).map((r, i) => parseRow(r, `${what}: row ${i}`));

export interface RepoCandidates {
	repo: string;
	window: Window;
	closed: number;
	candidates: Candidate[];
	carried: Record<string, Verdict>;
}

export function buildCandidatesText(list: RepoCandidates): string {
	const fresh = list.candidates.filter(
		(c) => !(String(c.number) in list.carried),
	);
	return [
		`${list.repo}, ${list.window.start.slice(0, 10)} → ${list.window.end.slice(0, 10)}: ${list.closed} closed tickets, ${list.candidates.length} candidates, ${fresh.length} not classified by an earlier row${fresh.length === 0 ? "." : ":"}`,
		"",
		...fresh.map(
			(c) =>
				`- #${c.number} [${c.signals.join(", ")}]${c.causedBy.length === 0 ? "" : ` caused by ${c.causedBy.join(", ")}`} — ${c.title}`,
		),
		"",
	].join("\n");
}

function describeLimit(row: Row): string {
	if (row.standing === "pooled") return "judged in the pool";
	if (row.baseline === null) return "no baseline: nothing closed yet";
	return `baseline ${row.baseline}, budget ${ceilingOf({ baseline: row.baseline, budget: row.budget })}`;
}

export const buildRowText = (row: Row): string =>
	[
		`${row.repo} — Escapes: ${row.escapes} in ${row.closed} closed = ${row.per100 ?? "n/a"} per 100 (${describeLimit(row)}).`,
		`Founder-reaching: ${row.founderReaching}. Closed \`bug\` tickets, no limit on them: ${row.bugs ?? "not counted"}.`,
		...(row.longRun === null
			? []
			: [
					`Over ${LONG_RUN_DAYS} days, for information: ${row.longRun.escapes} in ${row.longRun.closed} = ${rateOf(row.longRun) ?? "n/a"} per 100.`,
				]),
		"",
		...row.escapeList.map(
			(e) =>
				`- #${e.issue} — ${e.cuts.length === 0 ? "no cut traced" : `traced to ${e.cuts.join(", ")}`}${e.outsideVisible ? " — hard to undo or outside-visible" : ""}${e.founderReaching ? " — reached the founder" : ""}`,
		),
		...(row.standing === "pooled"
			? []
			: [
					"",
					"Readings:",
					...(row.readings.length === 0
						? ["- none: every cut stays"]
						: row.readings.map((r) => `- ${r.kind}: ${r.act}`)),
				]),
		"",
	].join("\n");

const newestOf = (rows: Row[], repo: string): Row | undefined =>
	rows.findLast((r) => r.repo === repo);

export function buildMorningLine(rows: Row[], nowMs: number): string | null {
	const core = newestOf(rows, CORE_REPO);
	if (core === undefined) return null;
	const age = Math.floor((nowMs - Date.parse(core.window.end)) / DAY_MS);
	const limits =
		core.baseline === null
			? ""
			: `, against the ${core.baseline} baseline and the ${ceilingOf({ baseline: core.baseline, budget: core.budget })} budget`;
	const over = [...new Set(rows.map((r) => r.repo))]
		.filter((repo) => repo !== CORE_REPO)
		.flatMap((repo) => newestOf(rows, repo)?.readings ?? [])
		.filter((r) => r.kind === "over-budget")
		.map((r) => ` Over its limit — ${r.act}.`);
	return `${core.per100 ?? "n/a"} escapes per 100 closed tickets over the ${WINDOW_DAYS} days to ${core.window.end.slice(0, 10)} (${core.escapes} in ${core.closed})${limits}; ${core.founderReaching} reached you.${age > STALE_ROW_DAYS ? ` The weekly row is ${age} days old.` : ""}${over.join("")}`;
}
