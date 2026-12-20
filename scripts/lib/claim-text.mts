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

const viewCommand = ({ repo, number }: Issue) =>
	`gh issue view ${number} --repo ${repo}`;

export const commentsCommand = (issue: Issue) =>
	`${viewCommand(issue)} --comments`;

const labelLine = ({ labels }: Issue) =>
	`labels: ${labels.length > 0 ? labels.join(", ") : "(none)"}`;

const ticketPart = (issue: Issue): Part => ({
	heading: `#${issue.number} ${issue.title}\nstate: ${issue.state}\n${labelLine(issue)}\n\n`,
	body: `${issue.body}\n\n`,
	restCommand: viewCommand(issue),
});

const commentPart = (repo: string, c: IssueComment): Part => ({
	heading: `Comment by ${c.login}, ${c.created_at} — ${c.html_url}\n\n`,
	body: `${c.body}\n\n`,
	restCommand: `gh api repos/${repo}/issues/comments/${c.html_url.slice(c.html_url.lastIndexOf("-") + 1)} --jq .body`,
});

function parentPart({ issue, parent }: ClaimRead): Part {
	if (parent === "unread") return { heading: "", body: "", restCommand: "" };
	if (!parent)
		return {
			heading: `No parent: #${issue.number} is standalone.\n`,
			body: "",
			restCommand: "",
		};
	return {
		heading: `Parent #${parent.number} ${parent.title}\n${labelLine(parent)}\n\n`,
		body: `${parent.body}\n`,
		restCommand: viewCommand(parent),
	};
}

const wholeText = (p: Part) => p.heading + p.body;

const cutNote = (chars: number, command: string) =>
	`… ${chars} more characters: \`${command}\`\n\n`;

const buildShortest = (p: Part) =>
	p.heading + cutNote(p.body.length, p.restCommand);

const measureFloor = (p: Part) =>
	Math.min(wholeText(p).length, buildShortest(p).length);

function fitPart(p: Part, room: number): string {
	const whole = wholeText(p);
	if (whole.length <= Math.max(room, measureFloor(p))) return whole;
	const kept = p.body
		.slice(0, Math.max(0, room - buildShortest(p).length))
		.replace(/[\uD800-\uDBFF]$/, "");
	return p.heading + kept + cutNote(p.body.length - kept.length, p.restCommand);
}

const omittedLine = (count: number, issue: Issue) =>
	count > 0
		? `${count} older comment(s) not printed: \`${commentsCommand(issue)}\`\n\n`
		: "";

function fitOlderNewestFirst(
	older: readonly Part[],
	issue: Issue,
	room: number,
): string {
	let left = room;
	let text = "";
	for (let at = older.length - 1; at >= 0; at--) {
		const p = older[at];
		const forThis = left - omittedLine(at, issue).length;
		if (!p || forThis < measureFloor(p))
			return omittedLine(at + 1, issue) + text;
		const fitted = fitPart(p, forThis);
		text = fitted + text;
		left -= fitted.length;
		if (fitted !== wholeText(p)) return omittedLine(at, issue) + text;
	}
	return text;
}

export function buildClaimText(read: ClaimRead, room: number): string {
	const { issue } = read;
	const ticket = ticketPart(issue);
	const comments = read.comments.map((c) => commentPart(issue.repo, c));
	const newest = comments.slice(-1);
	const older = comments.slice(0, -1);
	const parent = parentPart(read);

	const olderFloor = omittedLine(older.length, issue).length;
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
