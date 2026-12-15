import { isStrings, objectOrThrow, objectsOrThrow } from "./json-shape.mts";
import {
	ceilingOf,
	type Limits,
	parseRow,
	type Row,
	round,
} from "./lapse-check.mts";
import { malformedAnswerError } from "./outcome-error.js";

export const UNITS = "docs/data/machinery-units.json";
export const RECORD = "docs/data/machinery-rescore.jsonl";
export const DUE_TITLE = "Machinery re-score due";

// ruled, #7947 Q1
export const QUARTER_DAYS = 91;
const DAY_MS = 86_400_000;
// measured, #7947: 44 min, the median fix of an escaped fault, standing for both I and L
const ESCAPE_COST_S = 2640;
// guess, #7947: the share of a cut unit's faults a later check still finds
const LATER_FIND_SHARE = 0.2;
// guess, #7947: zero catches in N tickets count as this many, the rule of three's bound
const ZERO_CATCH_FLOOR = 3;
// guess, #7947: T at most this share of the expected loss is kept, after Gordon–Loeb
const KEEP_SHARE = 1 / 3;
// measured, #7953: 1% of the 27.3-minute mean in-session time per ticket, #7955's keep line
const MATERIAL_S = 16;
// guess, #8065: the step a quiet quarter takes off the loss budget, per 100 tickets
const TIGHTEN_STEP = 1;
// guess, #8065: the loss budget never tightens below this, per 100 tickets
const BUDGET_FLOOR = 1;

const SCORINGS = ["catches", "growth", "time-saved", "unmeasured"] as const;
const SEVERITIES = ["high", "low"] as const;
const VERDICTS = ["keep", "rebuild", "demote", "cut", "remove"] as const;
const LOSING = new Set<string>(["demote", "cut", "remove"]);

type Scoring = (typeof SCORINGS)[number];
type RuledVerdict = (typeof VERDICTS)[number];

export interface Unit {
	id: string;
	name: string;
	source: string;
	scoring: Scoring;
	seconds: number;
	catchesPer100: number | null;
	severity: (typeof SEVERITIES)[number];
	rulings: string[];
	verdict: RuledVerdict;
	pending: number | null;
	review: { date: string; successCatches: number } | null;
}

interface Figures {
	kind: "figures";
	seconds: number;
	catches: number;
	tickets: number;
}
type Measured =
	| Figures
	| {
			kind: "judged";
			verdict: RuledVerdict;
			why: string;
			predictedPer100: number;
	  };

type Route = "none" | "delegated" | "round";

export interface Judged {
	unit: string;
	verdict: RuledVerdict | "pending" | "renew" | "restore" | "held";
	route: Route;
	basis: string;
	seconds: number;
	predictedPer100: number;
	measured: boolean;
}

const oneOf = <T extends string>(
	kinds: readonly T[],
	v: unknown,
	what: string,
): T => {
	const known = kinds.find((k) => k === v);
	if (known === undefined)
		throw malformedAnswerError(`${what} is not one of ${kinds.join(", ")}`);
	return known;
};

const numberOrNull = (v: unknown, what: string): number | null => {
	if (v === null || typeof v === "number") return v;
	throw malformedAnswerError(`${what} is not a number or null`);
};

function parseReview(v: unknown, what: string): Unit["review"] {
	if (v === null) return null;
	const o = objectOrThrow(v, what, {
		date: "string",
		successCatches: "number",
	});
	if (Number.isNaN(Date.parse(o.date)))
		throw malformedAnswerError(`${what}: date is not a date`);
	return { date: o.date, successCatches: o.successCatches };
}

export function parseUnits(v: unknown): Unit[] {
	const units = objectsOrThrow(v, UNITS, {
		id: "string",
		name: "string",
		source: "string",
		seconds: "number",
	}).map((o): Unit => {
		const what = `${UNITS}: ${o.id}`;
		if (!isStrings(o.rulings))
			throw malformedAnswerError(`${what}: rulings is not a list of ids`);
		return {
			id: o.id,
			name: o.name,
			source: o.source,
			scoring: oneOf(SCORINGS, o.scoring, `${what}: scoring`),
			seconds: o.seconds,
			catchesPer100: numberOrNull(o.catchesPer100, `${what}: catchesPer100`),
			severity: oneOf(SEVERITIES, o.severity, `${what}: severity`),
			rulings: o.rulings,
			verdict: oneOf(VERDICTS, o.verdict, `${what}: verdict`),
			pending: numberOrNull(o.pending, `${what}: pending`),
			review: parseReview(o.review, `${what}: review`),
		};
	});
	const ids = units.map((u) => u.id);
	const twice = ids.find((id, i) => ids.indexOf(id) !== i);
	if (twice !== undefined)
		throw malformedAnswerError(`${UNITS}: ${twice} is registered twice`);
	return units;
}

const isProtected = (unit: Unit) =>
	unit.severity === "high" || unit.rulings.length > 0;

function parseJudged(unit: Unit, o: Record<string, unknown>, what: string) {
	const verdict = oneOf(VERDICTS, o.verdict, `${what}: verdict`);
	if (typeof o.why !== "string" || o.why === "")
		throw malformedAnswerError(`${what}: a verdict needs its why`);
	if (LOSING.has(verdict) && isProtected(unit))
		throw malformedAnswerError(
			`${what}: ${verdict} on a unit the severity rule keeps (#7947): keep or rebuild it`,
		);
	if (LOSING.has(verdict) && typeof o.predictedPer100 !== "number")
		throw malformedAnswerError(
			`${what}: a ${verdict} needs its predictedPer100, the escapes per 100 it lets through`,
		);
	return {
		kind: "judged" as const,
		verdict,
		why: o.why,
		predictedPer100:
			typeof o.predictedPer100 === "number" ? o.predictedPer100 : 0,
	};
}

export function parseMeasured(
	v: unknown,
	what: string,
	units: Unit[],
): Map<string, Measured> {
	const byId = new Map(units.map((u) => [u.id, u]));
	return new Map(
		Object.entries(objectOrThrow(v, what)).map(
			([id, x]): [string, Measured] => {
				const unit = byId.get(id);
				if (unit === undefined)
					throw malformedAnswerError(`${what}: ${id} is no registered unit`);
				const o = objectOrThrow(x, `${what}: ${id}`);
				if (o.verdict !== undefined)
					return [id, parseJudged(unit, o, `${what}: ${id}`)];
				const f = objectOrThrow(x, `${what}: ${id}`, {
					seconds: "number",
					catches: "number",
					tickets: "number",
				});
				if (f.tickets <= 0)
					throw malformedAnswerError(`${what}: ${id}: tickets is not positive`);
				return [
					id,
					{
						kind: "figures",
						seconds: f.seconds,
						catches: f.catches,
						tickets: f.tickets,
					},
				];
			},
		),
	);
}

const routeOf = (unit: Unit, verdict: Judged["verdict"]): Route => {
	if (verdict === "keep" || verdict === "pending" || verdict === "renew")
		return "none";
	if (verdict === "restore") return "delegated";
	return unit.rulings.length > 0 ? "round" : "delegated";
};

function protectionOf(unit: Unit) {
	if (unit.severity === "high")
		return "it guards a hard-to-undo or outside-visible fault";
	if (unit.rulings.length > 0) return `it enforces ${unit.rulings.join(", ")}`;
	return null;
}

function ruleVerdict(
	unit: Unit,
	seconds: number,
	catchesPer100: number,
	caught: boolean,
): { verdict: RuledVerdict; basis: string } {
	const loss = round((catchesPer100 / 100) * ESCAPE_COST_S);
	const figures = `T ${seconds} s against an expected loss of ${loss} s per ticket (c ${round(catchesPer100)} per 100)`;
	if (seconds <= MATERIAL_S)
		return {
			verdict: "keep",
			basis: `${figures}; T is under the ${MATERIAL_S} s keep line`,
		};
	if (seconds <= loss * KEEP_SHARE)
		return {
			verdict: "keep",
			basis: `${figures}; T is at most a third of the loss`,
		};
	const protectedBy = protectionOf(unit);
	if (seconds <= loss || protectedBy !== null)
		return {
			verdict: "rebuild",
			basis: `${figures}${protectedBy === null ? "" : `; never cut: ${protectedBy}`}`,
		};
	return caught
		? {
				verdict: "demote",
				basis: `${figures}; it still catches, so sample it`,
			}
		: { verdict: "cut", basis: figures };
}

const keptAs = (unit: Unit, basis: string): Judged => ({
	unit: unit.id,
	verdict: unit.verdict,
	route: "none",
	basis,
	seconds: unit.seconds,
	predictedPer100: 0,
	measured: false,
});

function judgeSunset(
	unit: Unit & { review: NonNullable<Unit["review"]> },
	measured: Measured | undefined,
): Judged | null {
	if (measured?.kind !== "figures")
		throw malformedAnswerError(
			`${unit.id}: its review date ${unit.review.date} has passed: measure its seconds, catches and tickets`,
		);
	if (measured.catches >= unit.review.successCatches) return null;
	if (isProtected(unit)) return null;
	return {
		unit: unit.id,
		verdict: "remove",
		route: "delegated",
		basis: `failed its success test at ${unit.review.date}: ${measured.catches} true catches against ${unit.review.successCatches}`,
		seconds: measured.seconds,
		predictedPer100: round(
			(measured.catches / measured.tickets) * 100 * (1 - LATER_FIND_SHARE),
		),
		measured: true,
	};
}

function readingOf(unit: Unit, fresh: RuledVerdict, renewed: boolean) {
	const wasCut = unit.verdict === "cut" || unit.verdict === "demote";
	if (wasCut && (fresh === "keep" || fresh === "rebuild")) return "restore";
	if (renewed && fresh === "keep") return "renew";
	const stated =
		unit.catchesPer100 === null
			? null
			: ruleVerdict(
					unit,
					unit.seconds,
					unit.catchesPer100,
					unit.catchesPer100 > 0,
				).verdict;
	return fresh === stated ? unit.verdict : fresh;
}

function judgeFigures(unit: Unit, measured: Figures, renewed: boolean): Judged {
	const catchesPer100 =
		((measured.catches === 0 ? ZERO_CATCH_FLOOR : measured.catches) /
			measured.tickets) *
		100;
	const fresh = ruleVerdict(
		unit,
		measured.seconds,
		catchesPer100,
		measured.catches > 0,
	);
	const verdict = readingOf(unit, fresh.verdict, renewed);
	const from = `measured over ${measured.tickets} tickets: ${fresh.basis}`;
	const carried = verdict === unit.verdict && verdict !== fresh.verdict;
	return {
		unit: unit.id,
		verdict,
		route: verdict === unit.verdict ? "none" : routeOf(unit, verdict),
		basis: carried
			? `${from}; ${unit.source} ruled ${unit.verdict} on this same reading, so it carries`
			: from,
		seconds: measured.seconds,
		predictedPer100:
			verdict === "cut" || verdict === "demote"
				? round(catchesPer100 * (1 - LATER_FIND_SHARE))
				: 0,
		measured: true,
	};
}

export function judgeUnit(
	unit: Unit,
	measured: Measured | undefined,
	nowMs: number,
): Judged {
	if (unit.pending !== null)
		return {
			...keptAs(
				unit,
				`#${unit.pending} holds its ruled ${unit.verdict}: re-score once it closes`,
			),
			verdict: "pending",
			measured: true,
		};
	const review = unit.review;
	const reviewed = review !== null && Date.parse(review.date) <= nowMs;
	const sunset = reviewed ? judgeSunset({ ...unit, review }, measured) : null;
	if (sunset !== null) return sunset;
	if (measured === undefined)
		return keptAs(
			unit,
			`not re-measured: ${unit.source}'s ${unit.verdict} carries`,
		);
	if (measured.kind === "judged")
		return {
			...keptAs(unit, `judged by its ${unit.scoring} scoring: ${measured.why}`),
			verdict: measured.verdict,
			route: routeOf(unit, measured.verdict),
			predictedPer100: measured.predictedPer100,
			measured: true,
		};
	return judgeFigures(
		unit,
		measured,
		reviewed && measured.catches >= (review?.successCatches ?? 0),
	);
}

export function applyBudget(
	judged: Judged[],
	spent: number,
	limits: Limits,
	newestRate: number | null,
): { judged: Judged[]; headroom: number } {
	const ceiling = ceilingOf(limits);
	const over = newestRate !== null && newestRate > ceiling;
	let headroom = round(limits.budget - spent);
	const order = judged
		.map((j, i) => ({ j, i }))
		.filter(({ j }) => j.route === "delegated" && LOSING.has(j.verdict))
		.sort((a, b) => b.j.seconds - a.j.seconds);
	const out = [...judged];
	for (const { j, i } of order) {
		if (!over && j.predictedPer100 <= headroom) {
			headroom = round(headroom - j.predictedPer100);
			continue;
		}
		out[i] = {
			...j,
			verdict: "held",
			route: "none",
			basis: `${j.basis}; held: its ${j.predictedPer100} per 100 ${over ? `would add to a rate already over the ${ceiling} ceiling` : `exceeds the ${headroom} per 100 the loss budget has left`} (R7947-1)`,
		};
	}
	return { judged: out, headroom };
}

export const parseLapseRows = (rows: unknown[], what: string): Row[] =>
	rows.map((r, i) => parseRow(r, `${what}: row ${i}`));

export function resetLimits(
	limits: Limits,
	quarterRows: Row[],
): Limits & { why: string } {
	const counted = quarterRows.filter((r) => r.closed > 0);
	if (counted.length === 0)
		return {
			...limits,
			why: "no weekly lapse row this quarter: baseline and budget carry",
		};
	const untraced = counted.map(
		(r) =>
			((r.escapes - r.escapeList.filter((e) => e.cuts.length > 0).length) /
				r.closed) *
			100,
	);
	const baseline = round(untraced.reduce((a, b) => a + b, 0) / untraced.length);
	const quiet = counted.every((r) => r.readings.length === 0);
	const budget = quiet
		? Math.max(BUDGET_FLOOR, round(limits.budget - TIGHTEN_STEP))
		: limits.budget;
	return {
		baseline,
		budget,
		why: `baseline is the mean untraced rate of ${counted.length} weekly rows; ${quiet ? `no row gave a reading, so the budget tightens from ${limits.budget} to ${budget}` : `a row gave a reading, so the budget stays ${limits.budget}`}`,
	};
}

type RecordRow =
	| ({ mode: "seed" | "quarter"; date: string } & Limits)
	| { mode: "unit"; date: string };

export function parseRecord(rows: unknown[] | undefined): RecordRow[] {
	return objectsOrThrow(rows ?? [], RECORD, { date: "string" }).map(
		(o): RecordRow => {
			const mode = oneOf(
				["seed", "quarter", "unit"] as const,
				o.mode,
				`${RECORD}: ${o.date}: mode`,
			);
			if (mode === "unit") return { mode, date: o.date };
			const l = objectOrThrow(o, `${RECORD}: ${o.date}: a ${mode} row`, {
				baseline: "number",
				budget: "number",
			});
			return { mode, date: o.date, baseline: l.baseline, budget: l.budget };
		},
	);
}

export function newestLimits(record: RecordRow[]): Limits & { date: string } {
	const row = record.findLast(
		(r): r is Exclude<RecordRow, { mode: "unit" }> => r.mode !== "unit",
	);
	if (row === undefined)
		throw malformedAnswerError(`${RECORD} holds no seed or quarter row`);
	return row;
}

interface DueIssue {
	number: number;
	closedAt: string | null;
	createdAt: string;
}

export function judgeDue(
	find: (state: "closed" | "open") => DueIssue | null,
	seedDate: string,
	nowMs: number,
): { due: boolean; next: string; why: string } {
	const open = find("open");
	if (open) return { due: true, next: "now", why: `#${open.number} is open` };
	const closed = find("closed");
	const from = closed?.closedAt
		? { at: closed.closedAt, what: `#${closed.number} closed` }
		: { at: seedDate, what: `the seed row of ${RECORD}` };
	const nextMs = Date.parse(from.at) + QUARTER_DAYS * DAY_MS;
	const next = new Date(nextMs).toISOString().slice(0, 10);
	const due = nowMs >= nextMs;
	return {
		due,
		next,
		why: `${due ? `${QUARTER_DAYS} days have passed` : `under ${QUARTER_DAYS} days`} since ${from.what} on ${from.at.slice(0, 10)}`,
	};
}

export function judgeRun(
	input: {
		units: Unit[];
		limits: Limits & { date: string };
		lapse: Row[];
		spent: number;
		measured: Map<string, Measured>;
	},
	{ only, nowMs }: { only: string | undefined; nowMs: number },
) {
	const scope =
		only === undefined ? input.units : input.units.filter((u) => u.id === only);
	if (scope.length === 0) return null;
	const quarter = only === undefined;
	const next = quarter
		? resetLimits(
				input.limits,
				input.lapse.filter((r) => r.date > input.limits.date),
			)
		: {
				...input.limits,
				why: "a one-unit re-score: baseline and budget carry",
			};
	const newest = input.lapse.at(-1);
	const { judged, headroom } = applyBudget(
		scope.map((u) => judgeUnit(u, input.measured.get(u.id), nowMs)),
		input.spent,
		next,
		newest?.per100 ?? null,
	);
	const date = new Date(nowMs).toISOString().slice(0, 10);
	const text = [
		`Machinery re-score, ${date}: ${judged.length} unit${judged.length === 1 ? "" : "s"}${quarter ? "" : ` (${only}, on a lapse-check flag)`}.`,
		"",
		...judged.map(buildJudgedLine),
		"",
		`Baseline ${next.baseline} per 100, budget ${next.budget} per 100: ${next.why}.`,
		`Loss budget left after this run's delegated cuts: ${headroom} per 100 (active cuts already spend ${input.spent}).`,
	].join("\n");
	const verdicts = judged.map(({ unit, verdict, route }) => ({
		unit,
		verdict,
		route,
	}));
	return {
		text,
		row: quarter
			? {
					mode: "quarter",
					date,
					baseline: next.baseline,
					budget: next.budget,
					why: next.why,
					verdicts,
				}
			: { mode: "unit", date, verdicts },
		unmeasured: judged.filter((j) => !j.measured).map((j) => j.unit),
	};
}

const LABELS: Record<Judged["verdict"], string> = {
	keep: "keep",
	renew: "renew: passed its success test",
	rebuild: "rebuild cheaper",
	demote: "demote to sampled",
	cut: "cut",
	remove: "remove at sunset",
	restore: "put back",
	pending: "pending",
	held: "held under the loss budget",
};

export const buildJudgedLine = (j: Judged): string =>
	`- ${j.unit}: ${LABELS[j.verdict]}${j.route === "none" ? "" : ` — ${j.route === "round" ? "a round to the founder" : "a delegated decision"}`} — ${j.basis}`;
