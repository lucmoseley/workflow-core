import { gh, ghJson, SEARCH_CAP } from "./gh.js";
import { RELEASE_BUMP_LABEL } from "./issue-origin.js";
import { isObject, labelNames, objectsOrThrow } from "./json-shape.mts";
import { entryAt, lastEntry } from "./list-entry.mts";

const DAY_MS = 86_400_000;
const FIELDS = "number,title,body,closedAt,labels";

export interface ClosedIssue {
	number: number;
	title: string;
	body: string;
	closedAt: string;
	labels: string[];
	comments: string[];
}
export interface Window {
	start: string;
	end: string;
	days: string[];
}

export function windowOf(nowMs: number, length: number): Window {
	const endMs = Math.floor(nowMs / DAY_MS) * DAY_MS;
	return {
		start: new Date(endMs - length * DAY_MS).toISOString(),
		end: new Date(endMs).toISOString(),
		days: Array.from({ length }, (_, i) =>
			new Date(endMs - (length - i) * DAY_MS).toISOString().slice(0, 10),
		),
	};
}

const bodyOf = (v: unknown): string =>
	isObject(v) && typeof v.body === "string" ? v.body : "";

function parseClosed(v: unknown, what: string): ClosedIssue[] {
	return objectsOrThrow(v, what, {
		number: "number",
		title: "string",
		closedAt: "string",
	}).map((i) => ({
		number: i.number,
		title: i.title,
		closedAt: i.closedAt,
		body: typeof i.body === "string" ? i.body : "",
		labels: labelNames(i.labels),
		comments: Array.isArray(i.comments) ? i.comments.map(bodyOf) : [],
	}));
}

function listClosed(
	tracker: string,
	days: string[],
	query: { terms: string; fields: string },
): ClosedIssue[] {
	const first = entryAt(days, 0, "window day");
	const search = `${query.terms}closed:${first}..${lastEntry(days, "window day")}`;
	const rows = parseClosed(
		ghJson(
			[
				"issue",
				"list",
				"--repo",
				tracker,
				"--state",
				"closed",
				"--search",
				search,
				"--limit",
				String(SEARCH_CAP),
				"--json",
				query.fields,
			],
			{},
			gh,
		),
		`${tracker}: gh issue list --search ${search}`,
	);
	if (rows.length < SEARCH_CAP) return rows;
	if (days.length === 1)
		throw new Error(
			`${tracker}: ${search}: ${SEARCH_CAP} results, search's cap: some unread`,
		);
	const half = Math.ceil(days.length / 2);
	return [days.slice(0, half), days.slice(half)].flatMap((part) =>
		listClosed(tracker, part, query),
	);
}

export const readOwnClosed = (
	tracker: string,
	window: Window,
): ClosedIssue[] => [
	...new Map(
		listClosed(tracker, window.days, { terms: "", fields: FIELDS })
			.filter((i) => !i.labels.includes(RELEASE_BUMP_LABEL))
			.map((i) => [i.number, i]),
	).values(),
];

export function withCauseComments(
	tracker: string,
	window: Window,
	issues: ClosedIssue[],
): ClosedIssue[] {
	const commented = new Map(
		listClosed(tracker, window.days, {
			terms: '"Caused by" in:comments ',
			fields: `${FIELDS},comments`,
		}).map((i) => [i.number, i]),
	);
	return issues.map((i) => commented.get(i.number) ?? i);
}
