import { ghIssuesUpdatedSince, ghOpenIssues, parseErrLine } from "./gh.js";
import { gateLineOf, MAP_LABEL, resolveGate } from "./issue-gate.js";
import {
	isSameRepo,
	REF_FORMS,
	refRepoOf,
	scanIssueRefs,
} from "./issue-ref.mts";
import { objectsOrThrow } from "./json-shape.mts";
import { readTicketComments } from "./review-findings.js";
import type { Issue } from "./tracker-ops.js";
import { readIssue, readParent } from "./tracker-ops.js";

interface OpenIssue {
	number: number;
	title: string;
	body: string;
}

interface NamedGate {
	number: number;
	title: string;
	gateLine: string;
	parent: number | null;
	dateByParentOnly: boolean;
}

function sameTrackerRefs(texts: string[], repo: string): Set<number> {
	const out = new Set<number>();
	for (const text of texts)
		for (const r of scanIssueRefs(text, REF_FORMS.citation))
			if (isSameRepo(refRepoOf(r, repo), repo)) out.add(r.number);
	return out;
}

function holdingGate(body: string) {
	const { gateHolds, gateOnHolds } = resolveGate(body);
	const kind = gateHolds ? "until" : gateOnHolds ? "on" : null;
	const line = kind && gateLineOf(body, kind);
	return line ? { line, isDate: gateHolds } : null;
}

const readOpenIssues = (repo: string): OpenIssue[] =>
	objectsOrThrow(ghOpenIssues(repo), `${repo}'s open issues`, {
		number: "number",
	}).flatMap(({ number, title, body, pull_request }) =>
		pull_request
			? []
			: [
					{
						number,
						title: typeof title === "string" ? title : "",
						body: typeof body === "string" ? body : "",
					},
				],
	);

export function readNamedGates(
	repo: string,
	{ issue, parent }: { issue: Issue; parent: Issue | null },
	open: OpenIssue[] = readOpenIssues(repo),
): NamedGate[] {
	const comments = readTicketComments(repo, issue.number).map((c) => c.body);
	const parentBody =
		parent && !parent.labels.includes(MAP_LABEL) ? parent.body : "";
	const own = sameTrackerRefs([issue.body, ...comments], repo);
	const named = new Set([...own, ...sameTrackerRefs([parentBody], repo)]);
	named.delete(issue.number);
	if (parent) named.delete(parent.number);
	return open
		.flatMap((i) => {
			const gate = named.has(i.number) ? holdingGate(i.body) : null;
			if (!gate) return [];
			return [
				{
					number: i.number,
					title: i.title,
					gateLine: gate.line,
					parent: parent?.number ?? null,
					dateByParentOnly: gate.isDate && !own.has(i.number),
				},
			];
		})
		.sort((a, b) => a.number - b.number);
}

const readClosedSince = (repo: string, since: number) =>
	ghIssuesUpdatedSince(repo, new Date(since).toISOString())
		.flatMap(({ number, state, closed_at }) =>
			typeof number === "number" &&
			state === "closed" &&
			typeof closed_at === "string" &&
			Date.parse(closed_at) >= since
				? [{ closing: number, closedAt: closed_at }]
				: [],
		)
		.sort((a, b) => a.closing - b.closing);

export function readClosesNaming(repo: string, since: number) {
	const closed = readClosedSince(repo, since);
	const open = closed.length > 0 ? readOpenIssues(repo) : [];
	const closes: { closing: number; closedAt: string; gated: NamedGate[] }[] =
		[];
	const unread: { closing: number; why: string }[] = [];
	for (const { closing, closedAt } of closed) {
		try {
			const issue = readIssue(repo, closing);
			const gated = readNamedGates(
				repo,
				{ issue, parent: readParent(issue) },
				open,
			);
			closes.push({ closing, closedAt, gated });
		} catch (e) {
			unread.push({ closing, why: parseErrLine(e) });
		}
	}
	return { closes, unread };
}

export function buildNamedGatesText(
	closing: number,
	named: NamedGate[],
): string {
	if (named.length === 0) return "";
	const rows = named.map(
		(g) => `  #${g.number}  ${g.title}\n      ${g.gateLine}\n`,
	);
	return (
		`\nGATES TO RE-JUDGE — #${closing}'s close names ${named.length} open gated issue(s).\n` +
		`Re-read each gate against what #${closing} did: overtaken, comment the evidence\n` +
		"and strip the gate line; still holding, leave it.\n" +
		rows.join("")
	);
}
