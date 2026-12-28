import {
	isScriptOrigin,
	originOfLabels,
	RELEASE_BUMP_LABEL,
} from "./issue-origin.js";
import {
	numberOrNull,
	objectOrThrow,
	objectsOrThrow,
	stringMembers,
} from "./json-shape.mts";
import {
	type BalanceRow,
	buildBalanceText,
	parseBalanceRow,
} from "./repo-balance.mts";
import { bootstrap, median, ratio, sum } from "./throughput-readout.js";

export const DATASET = "docs/data/repo-gain.jsonl";
// guess, #8626
export const READING_DAYS = 28;
// guess, #8637
const READINGS_SHOWN = 3;
const DAY_MS = 86_400_000;

export interface ClaimWindow {
	tracker: string | null;
	issue: number;
	labels: string[] | null;
	processingMin: number;
}
interface Spread {
	median: number;
	medianCi: [number, number];
	mean: number;
	meanCi: [number, number];
}
export interface SessionUse {
	usd: number;
	hours: number;
	rounds: number;
}
interface Quality {
	date: string;
	per100: number | null;
	standing: string;
}
export interface GainRow {
	kind: "repo";
	repo: string;
	date: string;
	window: { start: string; end: string };
	closed: number;
	speed: (Spread & { tickets: number }) | null;
	usd: number;
	usdShare: number | null;
	hours: number;
	hoursShare: number | null;
	prompts: number;
	rounds: number;
	goalShare: number | null;
	feltHere: number;
	quality: Quality | null;
}
export interface SeatUse {
	dir: string;
	sevenDay: number | null;
	stale: boolean;
}
export interface SeatRow {
	kind: "seats";
	date: string;
	seats: SeatUse[];
}

const round = (n: number, places = 2) => Number(n.toFixed(places));
const roundOrNull = (n: number | null) => (n === null ? null : round(n, 3));

export function parseClaims(rows: unknown[], what: string): ClaimWindow[] {
	return objectsOrThrow(rows, what, {
		issue: "number",
		processing_min: "number",
	}).map((r) => ({
		tracker: typeof r.tracker === "string" ? r.tracker : null,
		issue: r.issue,
		labels: Array.isArray(r.labels) ? stringMembers(r.labels) : null,
		processingMin: r.processing_min,
	}));
}

const isBump = (c: ClaimWindow) =>
	c.labels?.includes(RELEASE_BUMP_LABEL) === true;

const UPKEEP_ORIGINS = ["retro", "architecture-scan"];
function isGoalWork(labels: string[]): boolean {
	const origin = originOfLabels(labels);
	return !(
		labels.includes("bug") ||
		isScriptOrigin(origin) ||
		(origin !== null && UPKEEP_ORIGINS.includes(origin))
	);
}

const meanOf = (xs: number[]) => ratio(sum(xs), xs.length);

function spreadOf(minutes: number[]): Spread | null {
	const [mid, mean] = [median(minutes), meanOf(minutes)];
	const [midCi, meanCi] = [
		bootstrap(minutes, median),
		bootstrap(minutes, meanOf),
	];
	if (mid === null || mean === null || midCi === null || meanCi === null)
		return null;
	const pair = ([lo, hi]: [number, number]): [number, number] => [
		round(lo),
		round(hi),
	];
	return {
		median: round(mid),
		medianCi: pair(midCi),
		mean: round(mean),
		meanCi: pair(meanCi),
	};
}

function measureWork(claims: ClaimWindow[]) {
	const own = claims.filter((c) => !isBump(c));
	const byTicket = new Map<number, number>();
	for (const c of own)
		byTicket.set(c.issue, (byTicket.get(c.issue) ?? 0) + c.processingMin);
	const spread = spreadOf([...byTicket.values()]);
	const minutesOf = (cs: ClaimWindow[]) => sum(cs.map((c) => c.processingMin));
	const labelled = own.filter((c) => c.labels !== null);
	return {
		speed: spread === null ? null : { tickets: byTicket.size, ...spread },
		goalShare: roundOrNull(
			ratio(
				minutesOf(labelled.filter((c) => isGoalWork(c.labels ?? []))),
				minutesOf(labelled),
			),
		),
	};
}

interface GainInput {
	repo: string;
	tracker: string;
	date: string;
	window: { start: string; end: string };
	closed: number;
	claims: ClaimWindow[];
	use: SessionUse;
	total: SessionUse;
	prompts: number;
	feltHere: number;
	quality: Quality | null;
}

export function buildGainRow(input: GainInput): GainRow {
	const { use, total } = input;
	return {
		kind: "repo",
		repo: input.repo,
		date: input.date,
		window: { start: input.window.start, end: input.window.end },
		closed: input.closed,
		...measureWork(input.claims.filter((c) => c.tracker === input.tracker)),
		usd: round(use.usd),
		usdShare: roundOrNull(ratio(use.usd, total.usd)),
		hours: round(use.hours),
		hoursShare: roundOrNull(ratio(use.hours, total.hours)),
		prompts: input.prompts,
		rounds: use.rounds,
		feltHere: input.feltHere,
		quality: input.quality,
	};
}

const pairOf = (v: unknown, what: string): [number, number] => {
	const [lo, hi] = Array.isArray(v) ? v : [];
	if (typeof lo !== "number" || typeof hi !== "number")
		throw new Error(`${what} is not a pair of numbers`);
	return [lo, hi];
};

function parseSpeed(v: unknown, what: string): GainRow["speed"] {
	if (v === null) return null;
	const o = objectOrThrow(v, what, {
		tickets: "number",
		median: "number",
		mean: "number",
	});
	return {
		tickets: o.tickets,
		median: o.median,
		medianCi: pairOf(o.medianCi, `${what}: medianCi`),
		mean: o.mean,
		meanCi: pairOf(o.meanCi, `${what}: meanCi`),
	};
}

function parseQuality(v: unknown, what: string): Quality | null {
	if (v === null) return null;
	const o = objectOrThrow(v, what, { date: "string", standing: "string" });
	return {
		date: o.date,
		per100: numberOrNull(o.per100, `${what}: per100`),
		standing: o.standing,
	};
}

function parseGainRow(v: unknown, what: string): GainRow {
	const o = objectOrThrow(v, what, {
		repo: "string",
		date: "string",
		closed: "number",
		usd: "number",
		hours: "number",
		prompts: "number",
		rounds: "number",
		feltHere: "number",
	});
	const window = objectOrThrow(o.window, `${what}: window`, {
		start: "string",
		end: "string",
	});
	return {
		kind: "repo",
		repo: o.repo,
		date: o.date,
		window: { start: window.start, end: window.end },
		closed: o.closed,
		speed: parseSpeed(o.speed, `${what}: speed`),
		goalShare: numberOrNull(o.goalShare, `${what}: goalShare`),
		usd: o.usd,
		usdShare: numberOrNull(o.usdShare, `${what}: usdShare`),
		hours: o.hours,
		hoursShare: numberOrNull(o.hoursShare, `${what}: hoursShare`),
		prompts: o.prompts,
		rounds: o.rounds,
		feltHere: o.feltHere,
		quality: parseQuality(o.quality, `${what}: quality`),
	};
}

function parseSeatRow(v: unknown, what: string): SeatRow {
	const o = objectOrThrow(v, what, { date: "string" });
	return {
		kind: "seats",
		date: o.date,
		seats: objectsOrThrow(o.seats, `${what}: seats`, {
			dir: "string",
		}).map((s) => ({
			dir: s.dir,
			sevenDay: numberOrNull(s.sevenDay, `${what}: sevenDay`),
			stale: s.stale === true,
		})),
	};
}

export type ReadingRow = GainRow | SeatRow | BalanceRow;

export function parseGainRows(
	rows: unknown[] | undefined,
	what: string,
): ReadingRow[] {
	return (rows ?? []).map((r, i) => {
		const at = `${what}: row ${i}`;
		const kind = objectOrThrow(r, at).kind;
		if (kind === "seats") return parseSeatRow(r, at);
		if (kind === "balance") return parseBalanceRow(r, at);
		return parseGainRow(r, at);
	});
}

export function buildSlipLine(
	rows: ReadingRow[],
	since: string,
): string | null {
	const newest = rows.findLast((r) => r.kind === "balance");
	return newest !== undefined &&
		newest.slips.length > 0 &&
		newest.date >= since.slice(0, 10)
		? buildBalanceText(newest)
		: null;
}

export function daysSinceNewest(
	rows: ReadingRow[],
	nowMs: number,
): number | null {
	const newest = rows.at(-1);
	return newest === undefined
		? null
		: Math.floor((nowMs - Date.parse(newest.date)) / DAY_MS);
}

const percent = (n: number | null) =>
	n === null ? "n/a" : `${round(n * 100, 1)}%`;
const usdText = (n: number) => `$${Math.round(n).toLocaleString("en-GB")}`;
const spreadText = (n: number, [lo, hi]: [number, number]) =>
	`${n} (${lo}–${hi})`;

function buildCells(row: GainRow): string[] {
	const isIdle = row.closed === 0;
	const rate = (n: number) => String(round((n / row.closed) * 100, 1));
	const own = (text: string) => (isIdle ? "–" : text);
	return [
		row.window.end.slice(0, 10),
		isIdle ? "no own work" : String(row.closed),
		row.speed === null
			? own("n/a")
			: spreadText(row.speed.median, row.speed.medianCi),
		row.speed === null
			? own("n/a")
			: spreadText(row.speed.mean, row.speed.meanCi),
		`${usdText(row.usd)}, ${percent(row.usdShare)}`,
		own(isIdle ? "" : `$${round(row.usd / row.closed)}`),
		own(isIdle ? "" : rate(row.prompts)),
		own(isIdle ? "" : rate(row.rounds)),
		percent(row.goalShare),
		`${Math.round(row.hours)} h, ${percent(row.hoursShare)}`,
		String(row.feltHere),
		row.quality === null
			? "n/a"
			: `${row.quality.per100 ?? "n/a"}${row.quality.standing === "pooled" ? " (judged in the pool)" : ""}`,
	];
}

const HEADINGS = [
	"Repo",
	"28 days to",
	"Tickets closed",
	"Median active minutes a ticket (95% interval)",
	"Mean active minutes a ticket (95% interval)",
	"Spend at list price, share of all",
	"Spend a ticket",
	"Prompts the founder typed per 100 closes",
	"Question rounds per 100 closes",
	"Goal work, a proxy for impact",
	"Active hours, share of all",
	"workflow-core tickets felt here",
	"Escapes per 100 closes",
];

const NOTES = [
	"No figure here is a target (R7738-725). Read a repo against its own past only, never against another repo. No line proves workflow-core caused a change.",
	"Version bumps are out of every ticket count and minute; spend and active hours still hold their sessions.",
	"Goal work is the share of ticket minutes on tickets that are no `bug` and that neither a script, a retro nor an architecture scan raised.",
];

const tableLine = (cells: string[]) => `| ${cells.join(" | ")} |`;

export function buildGainText(rows: ReadingRow[]): string {
	const gains = rows.filter((r) => r.kind === "repo");
	const seats = rows.findLast((r) => r.kind === "seats");
	const balance = rows.findLast((r) => r.kind === "balance");
	const repos = [...new Set(gains.map((r) => r.repo))];
	return [
		tableLine(HEADINGS),
		tableLine(HEADINGS.map(() => "---")),
		...repos.flatMap((repo) =>
			gains
				.filter((r) => r.repo === repo)
				.slice(-READINGS_SHOWN)
				.map((r) => tableLine([repo, ...buildCells(r)])),
		),
		"",
		...(seats === undefined
			? []
			: [
					`Each seat's weekly allowance used, ${seats.date}: ${seats.seats.map((s) => `${s.dir} ${s.stale || s.sevenDay === null ? "unread" : `${s.sevenDay}%`}`).join(", ")}.`,
					"",
				]),
		...(balance === undefined ? [] : [buildBalanceText(balance), ""]),
		...NOTES,
		"",
	].join("\n");
}
