import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach } from "vitest";
import { buildPage, stubGhRoutes } from "./gh-stub.ts";
import { defineTemplate } from "./git-fixture.ts";
import { runInProcess } from "./run-in-process.js";

export const SCRIPT = path.resolve(__dirname, "../spec-commits.js");
const REPO_URL = "https://api.github.com/repos/o/here";
export let dir: string;
export let repo: string;
const gitIn = (cwd: string, args: string[], date?: string) =>
	execFileSync("git", args, {
		cwd,
		encoding: "utf8",
		env: {
			...process.env,
			GIT_AUTHOR_NAME: "t",
			GIT_AUTHOR_EMAIL: "t@t",
			GIT_COMMITTER_NAME: "t",
			GIT_COMMITTER_EMAIL: "t@t",
			...(date ? { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : {}),
		},
	});
export const git = (args: string[], date?: string) => gitIn(repo, args, date);
const commitIn =
	(cwd: string) => (file: string, msg: string, date: string, body?: string) => {
		fs.writeFileSync(path.join(cwd, file), `${msg}${body ?? ""}`);
		gitIn(cwd, ["add", file]);
		gitIn(
			cwd,
			["commit", "-q", "--no-verify", "-m", msg, ...(body ? ["-m", body] : [])],
			date,
		);
	};
export const commit = (
	file: string,
	msg: string,
	date: string,
	body?: string,
) => commitIn(repo)(file, msg, date, body);
const template = defineTemplate((at) => {
	gitIn(at, ["init", "-q", "-b", "main"]);
	const seed = commitIn(at);
	seed("old.js", "Inherited tracker's bare cite (#10)", "2026-08-01T00:00:00Z");
	seed("a.js", "Build the first ticket (#11)", "2026-09-02T00:00:00Z");
	seed("n.js", "A neighbour's work (#99)", "2026-09-03T00:00:00Z");
	seed("b.js", "Fix as review found (#12 review)", "2026-09-04T00:00:00Z");
});
export let comments: Record<number, { body: string }[]>;
export let held: Record<number, unknown[]>;
const routes = (
	rowsByIssue: Record<number, unknown[]>,
	route: string,
	kind: string,
) =>
	Object.fromEntries(
		Object.entries(rowsByIssue).map(([n, rows]) => [
			`repos/{owner}/{repo}/issues/${n}/${route}`,
			buildPage(kind, rows),
		]),
	);
export const stub = (kids: unknown[]) =>
	stubGhRoutes(dir, {
		"repos/{owner}/{repo}/issues/10/sub_issues": buildPage(
			"subIssuesPage",
			kids,
		),
		...routes(held, "sub_issues", "subIssuesPage"),
		...routes(comments, "comments", "commentsPage"),
		"*/comments": buildPage("commentsPage", []),
		"repos/{owner}/{repo}/issues/10": {
			kind: "issue",
			value: {
				number: 10,
				created_at: "2026-09-01T00:00:00Z",
				repository_url: REPO_URL,
			},
		},
	});
export const run = (kids: unknown[], args: string[] = []) => {
	const r = runInProcess(SCRIPT, ["10", ...args], {
		cwd: repo,
		env: { ...process.env, ...stub(kids).env },
	});
	return { ...r, out: `${r.stdout}${r.stderr}` };
};
export const buildTicket = (
	number: number,
	state = "closed",
	repositoryUrl = REPO_URL,
) => ({
	number,
	state,
	repository_url: repositoryUrl,
});

export function setUpSpecRepo(): void {
	beforeEach(() => {
		comments = {};
		held = {};
		dir = fs.mkdtempSync(path.join(os.tmpdir(), "spec-commits-"));
		repo = template.instantiate(path.join(dir, "repo"));
	});
	afterEach(() => {
		fs.rmSync(dir, { recursive: true, force: true });
	});
}
