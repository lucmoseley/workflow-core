import { ghApiSlurp } from "./gh.js";
import { objectsOrThrow } from "./json-shape.mts";

export interface IssueComment {
	body: string;
	html_url: string;
	created_at: string;
}

export const readIssueComments = (repo: string, n: number): IssueComment[] =>
	objectsOrThrow(
		ghApiSlurp([`repos/${repo}/issues/${n}/comments`]),
		`${repo}#${n}'s comments`,
	).map((c) => ({
		body: String(c.body ?? ""),
		html_url: String(c.html_url ?? ""),
		created_at: String(c.created_at ?? ""),
	}));
