import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach } from "vitest";
import {
	GH_NOT_FOUND,
	type SubIssuesAnswer,
	subIssuesAnswer,
} from "./gh-fake.ts";
import {
	buildPage,
	type CitedFixture,
	installGhRoutesGraphql,
	type RouteAnswer,
	type StubGh,
	stubGhRoutes,
} from "./gh-stub.ts";
import { runInProcessAsync } from "./run-in-process.js";

const routesGraphql = installGhRoutesGraphql();

const SCRIPT = path.resolve(__dirname, "..", "check-issue-labels.js");

export let dir: string;

export interface Issue {
	number: number;
	title?: string;
	state?: string;
	labels?: string[];
	parent?: number | null;
	pull_request?: object;
	body?: string;
	updated_at?: string;
	repository_url?: string;
	parent_issue_url?: string;
	noTakes?: boolean;
	noState?: boolean;
	comments?: string[];
	latestRead?: "fail" | "empty";
	blockers?: { number: number; state: string }[] | "fail";
}

export const buildRow = ({
	labels,
	parent,
	noTakes,
	noState,
	comments,
	blockers: _blockers,
	latestRead: _latestRead,
	...i
}: Issue) => {
	const own = labels ?? [];
	const withTakes =
		noTakes || own.some((n) => n.startsWith("takes:"))
			? own
			: [...own, "takes:implement"];
	return {
		title: `t${i.number}`,
		...(noState ? {} : { state: "open" }),
		html_url: `http://example/${i.number}`,
		updated_at: new Date().toISOString(),
		labels: withTakes.map((name) => ({ name })),
		parent_issue_url: parent ? `http://api/issues/${parent}` : null,
		comments: comments?.length ?? 0,
		...i,
	};
};

const threadRoutes = (issues: Issue[]) => {
	const routes: Record<string, RouteAnswer> = {};
	for (const i of issues) {
		const at = `repos/{owner}/{repo}/issues/${i.number}`;
		const last = i.comments?.at(-1);
		if (i.latestRead === "fail") routes[`${at}/comments?*`] = GH_NOT_FOUND;
		else if (i.latestRead === "empty")
			routes[`${at}/comments?*`] = buildPage("commentsPage", []);
		else if (last !== undefined)
			routes[`${at}/comments?*`] = buildPage("commentsPage", [{ body: last }]);
		if (i.blockers === "fail")
			routes[`${at}/dependencies/blocked_by`] = GH_NOT_FOUND;
		else if (i.blockers)
			routes[`${at}/dependencies/blocked_by`] = buildPage(
				"blockedByPage",
				i.blockers,
			);
	}
	return routes;
};

export const NO_EDGES: Record<string, RouteAnswer> = {
	"*/sub_issues": subIssuesAnswer([]),
	"*/dependencies/blocked_by": buildPage("blockedByPage", []),
};

export const stubGh = (
	issues: Issue[],
	{
		failing = false,
		children = {} as Record<number, Issue[] | "fail" | "unreachable">,
		foreign = {} as Record<number, string>,
		cited = undefined as
			| Record<string, Record<number, CitedFixture>>
			| undefined,
	} = {},
) => {
	const rows = issues.map(buildRow);
	const kidsOf: Record<number, SubIssuesAnswer> = {};
	for (const r of rows)
		if (
			r.parent_issue_url?.startsWith("http://api/issues/") &&
			!("pull_request" in r)
		) {
			const n = Number(r.parent_issue_url.split("/").pop());
			const list = kidsOf[n];
			if (Array.isArray(list)) list.push(r);
			else kidsOf[n] = [r];
		}
	for (const [n, kids] of Object.entries(children))
		kidsOf[Number(n)] = typeof kids === "string" ? kids : kids.map(buildRow);
	const routes: Record<string, RouteAnswer> = threadRoutes(issues);
	for (const [n, a] of Object.entries(kidsOf))
		routes[`repos/{owner}/{repo}/issues/${n}/sub_issues`] = subIssuesAnswer(a);
	for (const [n, state] of Object.entries(foreign))
		routes[`repos/acme/lib/issues/${n}`] =
			state === "fail"
				? GH_NOT_FOUND
				: { kind: "issue", value: { number: Number(n), state }, slurp: true };
	Object.assign(routes, NO_EDGES);
	routes["repos/{owner}/{repo}/issues?*"] = buildPage("issuesPage", rows);
	const callLog = path.join(dir, "calls.log");
	return {
		...stubGhRoutes(dir, routes, {
			log: callLog,
			failing,
			cited,
			graphql: routesGraphql(),
		}),
		callLog,
	};
};

export const run = async (
	args: string[],
	stub: StubGh,
	extra: Record<string, string> = {},
) => {
	const r = await runInProcessAsync(SCRIPT, args, {
		env: {
			...process.env,
			...stub?.env,
			...extra,
			GITHUB_ACTIONS: "",
			CLAUDE_PROJECT_DIR: dir,
		},
	});
	return {
		status: r.status,
		out: `${r.stdout}${r.stderr}`,
		stdout: r.stdout,
	};
};

export const CLOSE = "\n\n**Close when:** the hostel replies.";

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "labels-test-"));
});
afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});
