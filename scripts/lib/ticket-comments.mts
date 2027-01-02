import { readIssueComments } from "./issue-comments.mts";
import { findTrackingIssuesByPrefix } from "./tracking-issue.js";

export const readTicketComments = ({
	title,
	label,
}: {
	title: string;
	label: string;
}): string[] =>
	findTrackingIssuesByPrefix({ titlePrefix: title, label }, "all")
		.filter((t) => t.title === title)
		.flatMap((t) => readIssueComments("{owner}/{repo}", t.number))
		.sort((a, b) => a.created_at.localeCompare(b.created_at))
		.map((c) => c.body);
