import { createHash } from "node:crypto";
import { byCodeUnit } from "./by-code-unit.js";
import { isStrings, objectOrThrow, objectsOrThrow } from "./json-shape.mts";
import { malformedAnswerError } from "./outcome-error.js";
import { sum } from "./throughput-readout.js";
import { weightedRateInterval } from "./weighted-rate-interval.mts";

// ruled, #8636 Q1: the cost shown to Luc
export const READS_PER_RUN = 30;
// guess, #8647
const NAMES_SHOWN = 6;
const LOG_STAMPS = new Set(["sha", "at", "repo", "session"]);

export interface LoggedCommit {
	sha: string;
	atMs: number;
	skipped: Record<string, string[]>;
}
export interface ReadVerdict {
	fault: boolean;
	outsideVisible: boolean;
	why: string;
}
export type Reads = Record<string, ReadVerdict>;
export interface Stratum {
	cut: string;
	start: string;
	end: string;
	logged: number;
	reads: Reads;
}
export interface Population {
	repo: string;
	cut: string;
	start: string;
	end: string;
	commits: LoggedCommit[];
	judgedOver: number;
}
export interface Draw extends Population {
	drawn: LoggedCommit[];
}
interface CutShare {
	cut: string;
	per100: number;
	logged: number;
	read: number;
	faults: number;
}
export interface CutFaults {
	per100: number;
	low: number;
	high: number;
	byCut: CutShare[];
}

export const round = (n: number) => Math.round(n * 100) / 100;
export const perHundred = (n: number, of: number) =>
	of === 0 ? 0 : (n / of) * 100;

const namesOf = (v: unknown): string[] => {
	if (isStrings(v)) return v;
	return typeof v === "string" ? [v] : [];
};

export function parseLoggedCommits(
	rows: Record<string, unknown>[],
): LoggedCommit[] {
	const bySha = new Map<string, LoggedCommit>();
	for (const row of rows) {
		if (typeof row.sha !== "string") continue;
		const sha = row.sha.toLowerCase();
		const atMs = Date.parse(String(row.at));
		if (Number.isNaN(atMs))
			throw malformedAnswerError(`the row of ${sha} has no date in at`);
		const known = bySha.get(sha) ?? { sha, atMs, skipped: {} };
		known.atMs = Math.min(known.atMs, atMs);
		for (const [key, v] of Object.entries(row)) {
			if (LOG_STAMPS.has(key)) continue;
			known.skipped[key] = [
				...new Set([...(known.skipped[key] ?? []), ...namesOf(v)]),
			];
		}
		bySha.set(sha, known);
	}
	return [...bySha.values()];
}

const drawKey = (p: Population, sha: string) =>
	createHash("sha256").update(`${p.end}\0${p.cut}\0${sha}`).digest("hex");

const weightDrop = ({ commits, judgedOver }: Population, n: number) =>
	commits.length / Math.max(judgedOver, 1) / (n * (n + 1));

export function drawSample(populations: Population[], size: number): Draw[] {
	const sizes = populations.map((p) => Math.min(1, p.commits.length));
	for (let left = size - sum(sizes); left > 0; left--) {
		let next = -1;
		let most = 0;
		for (const [i, p] of populations.entries()) {
			const n = sizes[i] ?? 0;
			const drop = n < p.commits.length ? weightDrop(p, n) : 0;
			if (drop > most) {
				most = drop;
				next = i;
			}
		}
		if (next === -1) break;
		sizes[next] = (sizes[next] ?? 0) + 1; // ruling:R8647-1
	}
	return populations.map((p, i) => ({
		...p,
		drawn: p.commits
			.map((c) => ({ c, key: drawKey(p, c.sha) }))
			.sort((a, b) => byCodeUnit(a.key, b.key))
			.slice(0, sizes[i])
			.map(({ c }) => c),
	}));
}

function parseReadVerdict(v: unknown, what: string): ReadVerdict {
	const o = objectOrThrow(v, what);
	if (typeof o.fault !== "boolean")
		throw malformedAnswerError(`${what}: field fault is not a boolean`);
	const why = typeof o.why === "string" ? o.why : "";
	if (o.fault && why === "")
		throw malformedAnswerError(`${what}: a fault needs its why`);
	return { fault: o.fault, outsideVisible: o.outsideVisible === true, why };
}

export const parseReads = (v: unknown, what: string): Reads =>
	Object.fromEntries(
		Object.entries(objectOrThrow(v, what)).map(([sha, x]) => [
			sha.toLowerCase(),
			parseReadVerdict(x, `${what} ${sha}`),
		]),
	);

export const parseReadsByCut = (
	v: unknown,
	what: string,
): Record<string, Reads> =>
	Object.fromEntries(
		Object.entries(objectOrThrow(v, what)).map(([cut, x]) => [
			cut,
			parseReads(x, `${what}: ${cut}`),
		]),
	);

export const parseStrata = (v: unknown, what: string): Stratum[] =>
	objectsOrThrow(v, what, {
		cut: "string",
		start: "string",
		end: "string",
		logged: "number",
	}).map((s) => ({
		cut: s.cut,
		start: s.start,
		end: s.end,
		logged: s.logged,
		reads: parseReads(s.reads, `${what}: ${s.cut}`),
	}));

export function judgeDraws(
	draws: Draw[],
	given: Record<string, Reads>,
): { strata: Stratum[]; faults: string[] } {
	const strayCuts = Object.keys(given).filter(
		(cut) => !draws.some((d) => d.cut === cut),
	);
	return {
		strata: draws.map((d) => ({
			cut: d.cut,
			start: d.start,
			end: d.end,
			logged: d.commits.length,
			reads: Object.fromEntries(
				d.drawn.flatMap(({ sha }) => {
					const verdict = given[d.cut]?.[sha];
					return verdict === undefined ? [] : [[sha, verdict]];
				}),
			),
		})),
		faults: [
			...strayCuts.map((cut) => `${cut} has no commit to read`),
			...draws.flatMap((d) => {
				const reads = given[d.cut] ?? {};
				const drawn = new Set(d.drawn.map((c) => c.sha));
				return [
					...[...drawn]
						.filter((sha) => reads[sha] === undefined)
						.map((sha) => `${d.cut} ${sha} is not judged`),
					...Object.keys(reads)
						.filter((sha) => !drawn.has(sha))
						.map((sha) => `${d.cut} ${sha} is judged but was not drawn`),
				];
			}),
		],
	};
}

function shareInWindow({ start, end }: Stratum, windowStart: string): number {
	const from = Date.parse(start);
	const to = Date.parse(end);
	return (to - Math.max(from, Date.parse(windowStart))) / (to - from);
}

export const faultsRead = (strata: Stratum[], cut: string) =>
	strata
		.filter((s) => s.cut === cut)
		.flatMap((s) =>
			Object.entries(s.reads).flatMap(([sha, v]) =>
				v.fault ? [{ sha, ...v }] : [],
			),
		);

const countReads = ({ reads }: Stratum) => Object.keys(reads).length;

const weighStratum = (s: Stratum, windowStart: string) => {
	const read = countReads(s);
	return {
		cut: s.cut,
		weight: read === 0 ? 0 : (s.logged * shareInWindow(s, windowStart)) / read,
		count: Object.values(s.reads).filter((v) => v.fault).length,
	};
};

export function countLetThrough(
	strata: Stratum[],
	cut: string,
	windowStart: string,
): number {
	return sum(
		strata
			.filter((s) => s.cut === cut)
			.map((s) => weighStratum(s, windowStart))
			.map((w) => w.weight * w.count),
	);
}

export function estimateCutFaults(
	strata: Stratum[],
	{ windowStart, closed }: { windowStart: string; closed: number },
): CutFaults | null {
	if (closed === 0) return null;
	const weighed = strata.map((s) => weighStratum(s, windowStart));
	const { low, high } = weightedRateInterval(weighed);
	const cuts = [...new Set(strata.map((s) => s.cut))];
	return {
		per100: round(
			perHundred(sum(weighed.map((w) => w.weight * w.count)), closed),
		),
		low: round(perHundred(low, closed)),
		high: round(perHundred(high, closed)),
		byCut: cuts.map((cut) => {
			const own = strata.filter((s) => s.cut === cut);
			return {
				cut,
				per100: round(
					perHundred(countLetThrough(own, cut, windowStart), closed),
				),
				logged: sum(own.map((s) => s.logged)),
				read: sum(own.map(countReads)),
				faults: faultsRead(own, cut).length,
			};
		}),
	};
}

export function parseCutFaults(v: unknown, what: string): CutFaults | null {
	if (v === null) return null;
	const o = objectOrThrow(v, what, {
		per100: "number",
		low: "number",
		high: "number",
	});
	return {
		per100: o.per100,
		low: o.low,
		high: o.high,
		byCut: objectsOrThrow(o.byCut, `${what}: byCut`, {
			cut: "string",
			per100: "number",
			logged: "number",
			read: "number",
			faults: "number",
		}).map(({ cut, per100, logged, read, faults }) => ({
			cut,
			per100,
			logged,
			read,
			faults,
		})),
	};
}

export const describeEstimate = (f: CutFaults): string =>
	`${f.per100} faults per 100 closed tickets (95% interval ${f.low} to ${f.high})`;

const describeSkipped = (skipped: LoggedCommit["skipped"]) =>
	Object.entries(skipped)
		.filter(([, names]) => names.length > 0)
		.map(([key, names]) => {
			const more = names.length - NAMES_SHOWN;
			return `${key}: ${names.slice(0, NAMES_SHOWN).join(", ")}${more > 0 ? ` and ${more} more` : ""}`;
		})
		.join("; ");

export const buildDrawText = (draws: Draw[]): string[] =>
	draws
		.filter((d) => d.drawn.length > 0)
		.flatMap((d) => [
			`${d.cut}: read ${d.drawn.length} of the ${d.commits.length} commits it skipped, ${d.start.slice(0, 10)} → ${d.end.slice(0, 10)}:`,
			...d.drawn.map((c) => `- ${c.sha} — ${describeSkipped(c.skipped)}`),
			"",
		]);
