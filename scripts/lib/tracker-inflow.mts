import { areaOf } from "./family-brake.mts";
import { minute as utcMinuteBare } from "./log-reading.js";

export const TITLE = "Tracker inflow is far above its rate";
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
// measured, workflow-core#7261: 60 and 100 fire identically on 10-13..12-07; 150 misses 11-28
const FLOOR = 100;
// measured, workflow-core#7261: 2.0 also fires on 7 ordinary October days; 3.0 misses 11-28 until 11-29T01Z
const MULTIPLE = 2.5;
// guess, workflow-core#7261: the queue-wait alarm's SERIES_DAYS likewise
const TRAILING_DAYS = 14;
// guess, workflow-core#7261: 2 search calls a reading, against the API's 30 a minute
export const EVERY_MS = HOUR_MS;
export const EVERY_TEXT = "an hour";

export interface Created {
	title: string;
	labels: string[];
}

export interface InflowPorts {
	repo: string;
	count: (query: string) => number;
	listCreated: (from: number, to: number) => Created[];
	lastClosedAt: () => number | null;
	fileOrRefresh: (body: string) => string;
}

interface Reading {
	repo: string;
	day: number;
	trailing: number;
	mean: number;
	multiple: number;
	trips: boolean;
	from: number;
	to: number;
}

const second = (t: number) => `${new Date(t).toISOString().slice(0, 19)}Z`;

const minute = (t: number) => `${utcMinuteBare(t)} UTC`;

export const createdRange = (from: number, to: number) =>
	`created:${second(from)}..${second(to)}`;

const createdQuery = (repo: string, from: number, to: number) =>
	`repo:${repo} is:issue ${createdRange(from, to)}`;

function readInflow(ports: InflowPorts, nowMs: number): Reading {
	const from = nowMs - DAY_MS;
	const day = ports.count(createdQuery(ports.repo, from, nowMs));
	const trailing = ports.count(
		createdQuery(ports.repo, from - TRAILING_DAYS * DAY_MS, from - 1000),
	);
	const mean = trailing / TRAILING_DAYS;
	const multiple = mean > 0 ? day / mean : Number.POSITIVE_INFINITY;
	return {
		repo: ports.repo,
		day,
		trailing,
		mean,
		multiple,
		trips: day >= FLOOR && multiple >= MULTIPLE,
		from,
		to: nowMs,
	};
}

function verdictLine(r: Reading): string {
	const multiple = Number.isFinite(r.multiple)
		? `${r.multiple.toFixed(1)} ×`
		: "no trailing issues, so no multiple";
	return `${r.day} issue(s) created in ${r.repo} in the 24 h to ${minute(r.to)}; ${r.trailing} in the ${TRAILING_DAYS} days before, a mean of ${r.mean.toFixed(1)} a day; ${multiple}. ${r.trips ? "Tripped" : "Not tripped"}: it trips at ${FLOOR} or more in 24 h and ${MULTIPLE} × the trailing mean or more.`;
}

const bump = (m: Map<string, number>, key: string) =>
	m.set(key, (m.get(key) ?? 0) + 1);

const table = (counts: Map<string, number>, heading: string) => [
	`| ${heading} | Issues |`,
	"| --- | --- |",
	...[...counts]
		.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
		.map(([k, n]) => `| ${k} | ${n} |`),
];

function buildBody(r: Reading, created: Created[]): string {
	const byOrigin = new Map<string, number>();
	const byArea = new Map<string, number>();
	for (const i of created) {
		bump(
			byOrigin,
			i.labels
				.filter((l) => l.startsWith("origin:"))
				.map((l) => `\`${l}\``)
				.join(", ") || "(no origin label)",
		);
		const area = areaOf(i.title);
		bump(byArea, area === null ? "(no area)" : `\`${area}\``);
	}
	return [
		verdictLine(r),
		"",
		`Read by \`scripts/report-tracker-inflow.mts\` (workflow-core#7298), at session start, at most once in ${EVERY_TEXT}. While this issue is open, each tripped reading refreshes this body. Find where the flood comes from, then brake, fix or file it, and close this issue; a tripped reading over a 24 h window that starts after the close files a fresh one.`,
		...(created.length < r.day
			? [
					"",
					`The tables below count the ${created.length} issue(s) the search would list, of the ${r.day} created.`,
				]
			: []),
		"",
		"## Last 24 h by origin label",
		"",
		...table(byOrigin, "Origin"),
		"",
		"## Last 24 h by title area",
		"",
		"A title's area is its first word naming a camelCase symbol or a tracked file, as the family brake reads it (`areaOf` in `scripts/lib/family-brake.mts`).",
		"",
		...table(byArea, "Area"),
	].join("\n");
}

export function inflowOutcome(
	ports: InflowPorts,
	nowMs: number,
	dryRun: boolean,
	finish: (body: string) => string = (b) => b,
): string {
	const r = readInflow(ports, nowMs);
	const line = verdictLine(r);
	const body = () => finish(buildBody(r, ports.listCreated(r.from, r.to)));
	if (dryRun) return `${r.trips ? body() : line}\n\nDry run; nothing filed.`;
	if (!r.trips) return line;
	const closed = ports.lastClosedAt();
	if (closed !== null && closed > r.from)
		return `${line} "${TITLE}" was closed at ${minute(closed)}, inside this window.`;
	return `${line} ${ports.fileOrRefresh(body())}`;
}
