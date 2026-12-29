import { parseCauseShas } from "./cause-line.js";
import { type ClosedIssue, type Window, windowOf } from "./closed-issues.mts";
import {
	buildDrawText,
	type CutFaults,
	countLetThrough,
	type Draw,
	describeEstimate,
	drawSample,
	estimateCutFaults,
	faultsRead,
	type LoggedCommit,
	type Population,
	parseCutFaults,
	parseStrata,
	perHundred,
	READS_PER_RUN,
	round,
	type Stratum,
} from "./cut-sample.mts";
import { SHA_SHAPE } from "./git.js";
import { objectOrThrow, objectsOrThrow, oneOf } from "./json-shape.mts";
import { malformedAnswerError } from "./outcome-error.js";
import { CORE_REPO } from "./plugin-repos.mts";
import { sum } from "./throughput-readout.js";

// ruled, workflow-core#7947 Q1
export const WINDOW_DAYS = 28;
// guess, workflow-core#8626
export const LONG_RUN_DAYS = 91;
// guess, workflow-core#8647
export const POOL_UNDER = 184;
export const POOL = "pool";
const BUG_LABEL = "bug";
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
	budget: number;
	cutFaults: CutFaults | null;
	strata: Stratum[];
	escapeList: EscapedDefect[];
	readings: Reading[];
	verdicts: Record<string, Verdict>;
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
		if (
			typeof c.restoredAt === "string" &&
			Number.isNaN(Date.parse(c.restoredAt))
		)
			throw malformedAnswerError(`${CUTS}: ${c.id}: restoredAt is not a date`);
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

const rateOf = ({ closed, escapes }: LongRun): number | null =>
	closed === 0 ? null : round(perHundred(escapes, closed));
const countBugs = (issues: ClosedIssue[]): number =>
	issues.filter((i) => i.labels.includes(BUG_LABEL)).length;

export const strataSince = (
	rows: Row[],
	{ repo, putBack }: { repo: string; putBack: Set<string> },
	start: string,
): Stratum[] =>
	rows
		.filter((r) => r.repo === repo)
		.flatMap((r) => r.strata)
		.filter((s) => s.end > start && !putBack.has(s.cut));

export const carriedVerdicts = (
	rows: Row[],
	repo: string,
): Record<string, Verdict> =>
	Object.assign(
		{},
		...rows.filter((r) => r.repo === repo).map((r) => r.verdicts),
	);

function judgeSevere(
	cut: Cut,
	escapes: EscapedDefect[],
	faults: ReturnType<typeof faultsRead>,
): Reading[] {
	const severe = [
		...escapes
			.filter((e) => e.outsideVisible && e.cuts.includes(cut.id))
			.map((e) => `#${e.issue}`),
		...faults
			.filter((f) => f.outsideVisible && f.cut === cut.id)
			.map((f) => f.sha),
	];
	return severe.length === 0
		? []
		: [
				{
					kind: "severe",
					cut: cut.id,
					act: `${describePutBack(cut)}, at once: hard-to-undo or outside-visible fault ${severe.join(", ")} traces to it`,
				},
			];
}

function judgeRescore(
	cut: Cut,
	strata: Stratum[],
	{ window, closedAts }: ClosedSpan,
): Reading[] {
	const since = Date.parse(cut.cutAt);
	const closedSince = closedAts.filter((at) => Date.parse(at) >= since).length;
	const rate = perHundred(
		countLetThrough(strata, cut.id, window.start),
		closedSince,
	);
	return rate > RESCORE_FACTOR * cut.predictedPer100
		? [
				{
					kind: "rescore",
					cut: cut.id,
					act: `re-score ${cut.id} (#${cut.ticket}) at once by the verdict rule (workflow-core#7947): an estimated ${round(rate)} faults let through per 100 of the ${closedSince} closed since the cut, against ${RESCORE_FACTOR} × its predicted ${cut.predictedPer100}`,
				},
			]
		: [];
}

export interface CutsThere {
	inForce: Cut[];
	putBack: Set<string>;
}

export function splitCuts(cuts: Cut[], pinnedMs: number): CutsThere {
	const made = cuts.filter((c) => Date.parse(c.cutAt) <= pinnedMs);
	const isBack = (c: Cut) =>
		c.restoredAt !== null && Date.parse(c.restoredAt) <= pinnedMs;
	return {
		inForce: made.filter((c) => !isBack(c)),
		putBack: new Set(made.filter(isBack).map((c) => c.id)),
	};
}

const newestFirst = (cuts: Cut[]): Cut[] =>
	cuts.toSorted((a, b) => Date.parse(b.cutAt) - Date.parse(a.cutAt));

const describePutBack = (cut: Cut): string =>
	cut.restoredAt === null
		? `put back ${cut.id} (#${cut.ticket})`
		: `move the workflow-core pin past ${cut.restoredAt}, when ${cut.id} (#${cut.ticket}) was put back`;

function judgeOver(
	repo: string,
	faults: CutFaults | null,
	{ cuts, budget }: { cuts: Cut[]; budget: number },
): Reading[] {
	if (faults === null || faults.per100 <= budget) return [];
	const [latest] = newestFirst(cuts);
	const said = `${repo === CORE_REPO ? "" : `${repo}: `}the cuts let through ${describeEstimate(faults)}, over the ${budget} allowed`;
	return [
		{
			kind: "over-budget",
			cut: latest?.id ?? null,
			act:
				latest === undefined
					? `${said}, with no cut in force: file a ticket on the cause`
					: `${said}: ${describePutBack(latest)} (R8636-1)`,
		},
	];
}

export function readingSpan(
	repo: string,
	closedInWindow: number,
	nowMs: number,
): { isPooled: boolean; span: Window } {
	const isPooled = repo !== CORE_REPO && closedInWindow < POOL_UNDER;
	return {
		isPooled,
		span: windowOf(nowMs, isPooled ? LONG_RUN_DAYS : WINDOW_DAYS),
	};
}

interface ClosedSpan {
	window: Window;
	closedAts: string[];
}

interface RowInput {
	repo: string;
	isPooled: boolean;
	nowMs: number;
	issues: ClosedIssue[];
	candidates: Candidate[];
	verdicts: Record<string, Verdict>;
	cuts: Cut[];
	shadow: Map<string, string[]>;
	untraced: Map<string, string>;
	budget: number;
	strata: Stratum[];
	pastStrata: Stratum[];
}

function judgeReadings(
	input: RowInput & ClosedSpan,
	{
		escapes,
		cutFaults,
		strata,
	}: {
		escapes: EscapedDefect[];
		cutFaults: CutFaults | null;
		strata: Stratum[];
	},
): Reading[] {
	const { repo, isPooled, cuts, budget, untraced } = input;
	const active = newestFirst(cuts);
	const faults = faultsRead(strata, input.window.start);
	return [
		...(isPooled ? [] : judgeOver(repo, cutFaults, { cuts, budget })),
		...active.flatMap((c) => judgeSevere(c, escapes, faults)),
		...(repo === CORE_REPO ? active : []).flatMap((c): Reading[] => {
			const why = untraced.get(c.id);
			return why === undefined
				? judgeRescore(c, strata, input)
				: [
						{
							kind: "untraced",
							cut: c.id,
							act: `trace ${c.id} (#${c.ticket}) where its shadow log reads: ${why}`,
						},
					];
		}),
	];
}

interface RepoLogs {
	repo: string;
	putBack: Set<string>;
	isPooled: boolean;
	closedInWindow: number;
	logged: Map<string, LoggedCommit[]>;
}

export function drawWeek(
	repos: RepoLogs[],
	past: Row[],
	window: Window,
): Map<string, Draw[]> {
	const pooledClosed = sum(
		repos.filter((r) => r.isPooled).map((r) => r.closedInWindow),
	);
	const populations = repos.flatMap((r) =>
		[...r.logged].flatMap(([cut, commits]): Population[] => {
			if (r.putBack.has(cut)) return [];
			const start =
				strataSince(past, r, window.start)
					.filter((s) => s.cut === cut)
					.map((s) => s.end)
					.sort()
					.at(-1) ?? window.start;
			if (start >= window.end) return [];
			const from = Date.parse(start);
			const to = Date.parse(window.end);
			return [
				{
					repo: r.repo,
					cut,
					start,
					end: window.end,
					commits: commits.filter((c) => c.atMs >= from && c.atMs < to),
					judgedOver: r.isPooled ? pooledClosed : r.closedInWindow,
				},
			];
		}),
	);
	const draws = drawSample(populations, READS_PER_RUN);
	return new Map(
		repos.map((r) => [r.repo, draws.filter((d) => d.repo === r.repo)]),
	);
}

export function buildRow(input: RowInput): Row {
	const window = windowOf(input.nowMs, WINDOW_DAYS);
	const isSinceStart = (x: { closedAt: string }) => x.closedAt >= window.start;
	const issues = input.issues.filter(isSinceStart);
	const candidates = input.candidates.filter(isSinceStart);
	const verdictOf = (c: Candidate) => input.verdicts[String(c.number)];
	const escapes = candidates.flatMap((c): EscapedDefect[] => {
		const v = verdictOf(c);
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
	const closed = issues.length;
	const strata = [...input.pastStrata, ...input.strata];
	const cutFaults = estimateCutFaults(strata, {
		windowStart: window.start,
		closed,
	});
	return {
		repo: input.repo,
		standing: input.isPooled ? "pooled" : "own",
		date: new Date(input.nowMs).toISOString().slice(0, 10),
		window: { start: window.start, end: window.end },
		closed,
		candidates: candidates.length,
		escapes: escapes.length,
		founderReaching: escapes.filter((e) => e.founderReaching).length,
		per100: rateOf({ closed, escapes: escapes.length }),
		bugs: countBugs(issues),
		longRun: input.isPooled
			? {
					closed: input.issues.length,
					escapes: input.candidates.filter((c) => verdictOf(c)?.escape).length,
				}
			: null,
		budget: input.budget,
		cutFaults,
		strata: input.strata,
		escapeList: escapes,
		readings: judgeReadings(
			{ ...input, window, closedAts: issues.map((i) => i.closedAt) },
			{ escapes, cutFaults, strata },
		),
		verdicts: input.verdicts,
	};
}

const sumRuns = (runs: (LongRun | null)[]): LongRun => ({
	closed: sum(runs.map((r) => r?.closed ?? 0)),
	escapes: sum(runs.map((r) => r?.escapes ?? 0)),
});

interface PoolMember {
	row: Row;
	strata: Stratum[];
	inForce: Cut[];
}

export function buildPoolRow(all: PoolMember[], budget: number): Row | null {
	const pooled = all.filter((m) => m.row.standing === "pooled");
	const members = pooled.map((m) => m.row);
	const cutsById = new Map(
		pooled.flatMap((m) => m.inForce.map((c) => [c.id, c])),
	);
	const [first] = members;
	if (first === undefined) return null;
	const count = sumRuns(members);
	const cutFaults = estimateCutFaults(
		pooled.flatMap((m) => m.strata),
		{
			windowStart: first.window.start,
			closed: count.closed,
		},
	);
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
		budget,
		cutFaults,
		strata: [],
		escapeList: [],
		readings: judgeOver(
			`pool of ${members.map((m) => m.repo).join(", ")}`,
			cutFaults,
			{ cuts: [...cutsById.values()], budget },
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
		budget: o.budget,
		cutFaults: parseCutFaults(o.cutFaults, `${what}: cutFaults`),
		strata: parseStrata(o.strata, `${what}: strata`),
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

interface RepoCandidates {
	repo: string;
	root: string;
	window: Window;
	closed: number;
	candidates: Candidate[];
	carried: Record<string, Verdict>;
	draws: Draw[];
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
		...(list.draws.some((d) => d.drawn.length > 0)
			? [`Skipped commits to judge, in ${list.root}:`, ""]
			: []),
		...buildDrawText(list.draws),
	].join("\n");
}

function describeCutFaults({ cutFaults, budget, standing }: Row): string {
	if (cutFaults === null)
		return "Let through by the cuts: n/a, nothing closed.";
	if (cutFaults.byCut.length === 0)
		return "Let through by the cuts: none, no commit skipped.";
	const limit =
		standing === "pooled"
			? "judged in the pool"
			: `against the ${budget} allowed`;
	return `Let through by the cuts: an estimated ${describeEstimate(cutFaults)}, ${limit}.`;
}

export const buildRowText = (row: Row): string =>
	[
		`${row.repo} — ${describeCutFaults(row)}`,
		...(row.cutFaults?.byCut ?? []).map(
			(c) =>
				`- ${c.cut}: ${c.per100} per 100, from ${c.faults} faults in ${c.read} read of ${c.logged} skipped`,
		),
		`Escapes the keyword filter lists, no limit on them: ${row.escapes} in ${row.closed} closed = ${row.per100 ?? "n/a"} per 100.`,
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
		...(row.standing === "pooled" && row.readings.length === 0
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

export function latestStanding(
	rows: Row[],
	repo: string,
): Pick<Row, "date" | "per100" | "standing"> | null {
	const row = newestOf(rows, repo);
	return row === undefined
		? null
		: { date: row.date, per100: row.per100, standing: row.standing };
}

const isJudgedRow = (r: Row) => r.standing !== "pooled" && r.cutFaults !== null;

export function spendOf(
	rows: Row[],
	cuts: Cut[],
): { rate: number; unread: number } {
	const newestRun = rows
		.map((r) => r.date)
		.sort()
		.at(-1);
	const judged = rows.filter((r) => r.date === newestRun && isJudgedRow(r));
	const { inForce, putBack } = splitCuts(cuts, Number.POSITIVE_INFINITY);
	const rateLeft = ({ cutFaults }: Row) =>
		(cutFaults?.per100 ?? 0) -
		sum(
			(cutFaults?.byCut ?? [])
				.filter((c) => putBack.has(c.cut))
				.map((c) => c.per100),
		);
	const rate = round(Math.max(0, ...judged.map(rateLeft))); // ruling:R8685-2
	const read = new Set(
		judged.flatMap((r) =>
			(r.cutFaults?.byCut ?? []).filter((c) => c.read > 0).map((c) => c.cut),
		),
	);
	const unread = inForce.filter((c) => !read.has(c.id));
	return { rate, unread: round(sum(unread.map((c) => c.predictedPer100))) };
}

export function quarterOf(
	all: Row[],
	since: string,
): { weeks: number; isQuiet: boolean } {
	const rows = all.filter((r) => r.date > since);
	return {
		weeks: new Set(rows.filter(isJudgedRow).map((r) => r.date)).size,
		isQuiet: rows.every((r) => r.readings.length === 0),
	};
}

export function buildMorningLine(rows: Row[], nowMs: number): string | null {
	const core = newestOf(rows, CORE_REPO);
	if (core === undefined) return null;
	const age = Math.floor((nowMs - Date.parse(core.window.end)) / DAY_MS);
	const faults =
		core.cutFaults === null
			? "n/a"
			: `an estimated ${describeEstimate(core.cutFaults)}`;
	const over = [...new Set(rows.map((r) => r.repo))]
		.filter((repo) => repo !== CORE_REPO)
		.flatMap((repo) => newestOf(rows, repo)?.readings ?? [])
		.filter((r) => r.kind === "over-budget")
		.map((r) => ` Over its limit — ${r.act}.`);
	return `The cuts let through ${faults} over the ${WINDOW_DAYS} days to ${core.window.end.slice(0, 10)}, against the ${core.budget} allowed; ${core.founderReaching} known escapes reached you.${age > STALE_ROW_DAYS ? ` The weekly row is ${age} days old.` : ""}${over.join("")}`;
}
