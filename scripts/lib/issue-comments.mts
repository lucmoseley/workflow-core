import { ghApiSlurp } from "./gh.js";
import { asObject, objectsOrThrow } from "./json-shape.mts";

export interface IssueComment {
	login: string;
	body: string;
	html_url: string;
	created_at: string;
}

export const readIssueComments = (repo: string, n: number): IssueComment[] =>
	objectsOrThrow(
		ghApiSlurp([`repos/${repo}/issues/${n}/comments`]),
		`${repo}#${n}'s comments`,
	).map((c) => ({
		login: String(asObject(c.user)?.login ?? "ghost"),
		body: String(c.body ?? ""),
		html_url: String(c.html_url ?? ""),
		created_at: String(c.created_at ?? ""),
	}));
