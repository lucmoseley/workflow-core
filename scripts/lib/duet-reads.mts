import path from "node:path";
import {
	droppedBranch,
	duetBranch,
	isDroppedBranchOf,
	type Reading,
	type Ticket,
	type Tree,
} from "./duet-dispatch.mts";
import { MAP_COMMENTS, type MapComment } from "./duet-dispatch-due.mts";
import { readText } from "./file-read.js";
import { ghApiSlurp, ghApiSlurpAsync } from "./gh.js";
import { gitReader } from "./git.js";
import { asObject, objectsOrThrow } from "./json-shape.mts";
import { mainCheckout } from "./main-checkout.js";
import { queueLogFile, readQueueRows } from "./queue-log.js";

const buildPagedArgs = (route: string): string[] => [
	route,
	"-X",
	"GET",
	"-f",
	"per_page=100",
];
const COMMENTS = buildPagedArgs(MAP_COMMENTS);
const OPEN_ISSUES = [
	...buildPagedArgs("repos/{owner}/{repo}/issues"),
	"-f",
	"state=open",
];

const commentsOf = (raw: unknown): MapComment[] =>
	objectsOrThrow(raw, "the Duet credit map's comments", {
		body: "string",
		created_at: "string",
	}).map((c) => ({ body: c.body, at: Date.parse(c.created_at) }));

const ticketsOf = (raw: unknown): Ticket[] =>
	objectsOrThrow(raw, "the open issues", {
		number: "number",
		title: "string",
	}).map((i) => ({
		number: i.number,
		title: i.title,
		body: typeof i.body === "string" ? i.body : "",
	}));

export const readMapComments = (root: string): MapComment[] =>
	commentsOf(ghApiSlurp(COMMENTS, { cwd: root }));

export const readMapCommentsAsync = async (
	root: string,
): Promise<MapComment[]> =>
	commentsOf(await ghApiSlurpAsync(COMMENTS, { cwd: root }));

export const readOpenTickets = (root: string): Ticket[] =>
	ticketsOf(ghApiSlurp(OPEN_ISSUES, { cwd: root }));

export const readOpenTicketsAsync = async (root: string): Promise<Ticket[]> =>
	ticketsOf(await ghApiSlurpAsync(OPEN_ISSUES, { cwd: root }));

const ANCHORS_REL = ".claude/guard-registry-anchors.json";

function guardSet(root: string): Set<string> {
	const read = readText(path.join(root, ANCHORS_REL));
	if (read.state !== "read") throw new Error(`${ANCHORS_REL} is unreadable`);
	const anchors = asObject(JSON.parse(read.data));
	if (anchors === null) throw new Error(`${ANCHORS_REL} is not an object`);
	return new Set(Object.keys(anchors));
}

function trackedFiles(root: string): Set<string> {
	const r = gitReader(root)(["ls-files", "-z"], []);
	if (!r.ok) throw new Error(`git ls-files failed: ${r.why}`);
	return new Set(r.out.split("\0").filter(Boolean));
}

export function readTree(root: string): Tree {
	const reached = guardSet(root);
	const tracked = trackedFiles(root);
	return {
		isFile: (rel) => tracked.has(rel),
		isReached: (rel) => reached.has(rel),
	};
}

export function readRefState(root: string, n: number): Reading {
	const queued = `refs/heads/${duetBranch(n)}`;
	const r = gitReader(root)(
		["ls-remote", "origin", queued, `refs/heads/${droppedBranch(n)}*`],
		[],
	);
	if (!r.ok) return { ok: false, why: `git ls-remote origin failed: ${r.why}` };
	const heads = r.out
		.split("\n")
		.filter(Boolean)
		.map((l) => {
			const [sha = "", ref = ""] = l.split("\t");
			return { sha, branch: ref.replace(/^refs\/heads\//, "") };
		});
	const dropped = heads.find((h) => isDroppedBranchOf(n, h.branch, h.sha));
	const events = readQueueRows(queueLogFile(mainCheckout(root) ?? root)).filter(
		(row): row is typeof row & { event: "land" | "drop" } =>
			row.ref === queued && (row.event === "land" || row.event === "drop"),
	);
	const last = events.at(-1);
	return {
		ok: true,
		state: {
			queuedSha: heads.find((h) => h.branch === duetBranch(n))?.sha ?? null,
			dropped: dropped ?? null,
			lastEvent:
				last === undefined ? null : { event: last.event, sha: last.sha },
		},
	};
}
