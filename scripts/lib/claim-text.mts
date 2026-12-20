import { BASH_OUTPUT_MAX_CHARS } from "./bash-output-cap.mts";
import type { IssueComment } from "./issue-comments.mts";
import type { Issue } from "./tracker-ops.js";

export interface ClaimRead {
	issue: Issue;
	parent: Issue | "unread" | null;
	comments: readonly IssueComment[];
}

interface Part {
	heading: string;
	body: string;
	restCommand: string;
}

const buildViewCommand = ({ repo, number }: Issue) =>
	`gh issue view ${number} --repo ${repo}`;

export const buildCommentsCommand = (issue: Issue) =>
	`${buildViewCommand(issue)} --json comments`;

const buildLabelLine = ({ labels }: Issue) =>
	`labels: ${labels.length > 0 ? labels.join(", ") : "(none)"}`;

const buildTicketPart = (issue: Issue): Part => ({
	heading: `#${issue.number} ${issue.title}\nstate: ${issue.state}\n${buildLabelLine(issue)}\n\n`,
	body: `${issue.body}\n\n`,
	restCommand: buildViewCommand(issue),
});

const buildCommentPart = (repo: string, c: IssueComment): Part => ({
	heading: `Comment by ${c.login}, ${c.created_at} — ${c.html_url}\n\n`,
	body: `${c.body}\n\n`,
	restCommand: `gh api repos/${repo}/issues/comments/${c.id} --jq .body`,
});

function buildParentPart({ issue, parent }: ClaimRead): Part {
	if (parent === "unread") return { heading: "", body: "", restCommand: "" };
	if (!parent)
		return {
			heading: `No parent: #${issue.number} is standalone.\n`,
			body: "",
			restCommand: "",
		};
	return {
		heading: `Parent #${parent.number} ${parent.title}\n${buildLabelLine(parent)}\n\n`,
		body: `${parent.body}\n`,
		restCommand: buildViewCommand(parent),
	};
}

const buildWhole = (p: Part) => p.heading + p.body;

const buildCutNote = (chars: number, command: string) =>
	`\n… ${chars} more characters: \`${command}\`\n\n`;

const buildShortest = (p: Part) =>
	p.heading + buildCutNote(p.body.length, p.restCommand);

const measureFloor = (p: Part) =>
	Math.min(buildWhole(p).length, buildShortest(p).length);

function fitPart(p: Part, room: number): string {
	const whole = buildWhole(p);
	if (whole.length <= Math.max(room, measureFloor(p))) return whole;
	const kept = p.body
		.slice(0, Math.max(0, room - buildShortest(p).length))
		.replace(/[\uD800-\uDBFF]$/, "");
	return (
		p.heading + kept + buildCutNote(p.body.length - kept.length, p.restCommand)
	);
}

const buildOmittedLine = (count: number, issue: Issue) =>
	count > 0
		? `${count} older comment(s) not printed: \`${buildCommentsCommand(issue)}\`\n\n`
		: "";

function fitOlderNewestFirst(
	older: readonly Part[],
	issue: Issue,
	room: number,
): string {
	let left = room;
	let text = "";
	let unprinted = older.length;
	for (const p of older.toReversed()) {
		const forThis = left - buildOmittedLine(unprinted - 1, issue).length;
		if (forThis < measureFloor(p)) break;
		const fitted = fitPart(p, forThis);
		text = fitted + text;
		left -= fitted.length;
		unprinted--;
		if (fitted !== buildWhole(p)) break;
	}
	return buildOmittedLine(unprinted, issue) + text;
}

export const measureRoom = (beside: readonly string[]) =>
	beside.reduce((room, text) => room - text.length, BASH_OUTPUT_MAX_CHARS);

export function buildClaimText(read: ClaimRead, room: number): string {
	const { issue } = read;
	const ticket = buildTicketPart(issue);
	const comments = read.comments.map((c) => buildCommentPart(issue.repo, c));
	const newest = comments.slice(-1);
	const older = comments.slice(0, -1);
	const parent = buildParentPart(read);

	const olderFloor = buildOmittedLine(older.length, issue).length;
	let spare =
		room -
		olderFloor -
		[ticket, ...newest, parent].reduce((sum, p) => sum + measureFloor(p), 0);
	const take = (p: Part) => {
		const text = fitPart(p, measureFloor(p) + spare);
		spare -= text.length - measureFloor(p);
		return text;
	};
	const ticketText = take(ticket);
	const newestText = newest.map(take).join("");
	const olderText = fitOlderNewestFirst(older, issue, olderFloor + spare);
	spare -= olderText.length - olderFloor;
	return ticketText + olderText + newestText + take(parent);
}
