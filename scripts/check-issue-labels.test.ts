// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import HUMAN_BODIES from "./fixtures/takes-human-bodies.json" with {
	type: "json",
};
import { OVERRIDE_LINE, OVERRIDE_REASON } from "./lib/gate-judge-fake.ts";
import {
	GH_NOT_FOUND,
	type SubIssuesAnswer,
	subIssuesAnswer,
} from "./lib/gh-fake.ts";
import {
	buildPage,
	type CitedFixture,
	HERE,
	installGhRoutesGraphql,
	type RouteAnswer,
	type StubGh,
	stubGhRoutes,
	THERE,
} from "./lib/gh-stub.ts";
import { defineTemplate } from "./lib/git-fixture.ts";
import { overrideFingerprint } from "./lib/issue-gate.js";
import { runInProcessAsync } from "./lib/run-in-process.js";
import { TITLE as DRAIN_QUEUE_TITLE } from "./report-doc-map-budget.js";
import { TITLE as ROADMAP_CENSUS_TITLE } from "./report-roadmap-ceilings.js";

const routesGraphql = installGhRoutesGraphql();

const SCRIPT = path.resolve(__dirname, "check-issue-labels.js");

let dir: string;

interface Issue {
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

const rowOf = ({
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

const NO_EDGES: Record<string, RouteAnswer> = {
	"*/sub_issues": subIssuesAnswer([]),
	"*/dependencies/blocked_by": buildPage("blockedByPage", []),
};

const stubGh = (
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
	const rows = issues.map(rowOf);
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
		kidsOf[Number(n)] = typeof kids === "string" ? kids : kids.map(rowOf);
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

const run = async (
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

const MAP: Issue = { number: 96, labels: ["wayfinder:map"] };
const CLOSE = "\n\n**Close when:** the hostel replies.";
const OUTSIDE_BODY = `**Outside Claude Code:** email the hostel.${CLOSE}`;
const FAULT_TAGS = new Set(
	HUMAN_BODIES.map((b) => b.verdict).filter((v) => v !== "pass"),
);
const REPO_FILE_BODY =
	"**Outside Claude Code:** draw the flat/silhouette mark variant in Inkscape and save it into `docs/brand_assets/`.";
const ERRAND_BODY = `**Outside Claude Code:** pay for one month of Higgsfield Starter and one month of Midjourney Basic in the browser, and read three vendors' output-ownership clauses there.${CLOSE}`;

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "labels-test-"));
});
afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});

describe("children of a wayfinder map", () => {
	it("flags an unlabelled child as UNLABELLED, naming the issue", async () => {
		const r = await run(
			[],
			stubGh([
				MAP,
				{ number: 135, title: "no labels", parent: 96, noTakes: true },
			]),
		);
		expect(r.status).toBe(1);
		expect(r.out).toContain("UNLABELLED");
		expect(r.out).toContain("#135");
		expect(r.out).toContain("no labels at all");
	});

	it("stays silent on a labelled child", async () => {
		const r = await run(
			[],
			stubGh([MAP, { number: 136, parent: 96, labels: ["wayfinder:task"] }]),
		);
		expect(r.status).toBe(0);
		expect(r.out).toContain("OK");
	});

	it("flags a child labelled only outside the wayfinder family, naming the issue and the label it carries", async () => {
		const r = await run(
			[],
			stubGh([MAP, { number: 137, parent: 96, labels: ["Tech & Stack"] }]),
		);
		expect(r.status).toBe(1);
		expect(r.out).toContain("#137");
		expect(r.out).toContain("carries: Tech & Stack");
	});

	it("exempts a spec sitting under a map", async () => {
		const r = await run(
			[],
			stubGh([
				{ number: 8, labels: ["wayfinder:map"] },
				{ number: 51, parent: 8, labels: ["kind:spec", "takes:to-tickets"] },
			]),
		);
		expect(r.status).toBe(0);
	});

	it("exempts a brief sitting under a map (#578)", async () => {
		const r = await run(
			[],
			stubGh([
				MAP,
				{ number: 145, parent: 96, labels: ["kind:brief", "takes:to-spec"] },
			]),
		);
		expect(r.status).toBe(0);
	});

	it("exempts a nested map", async () => {
		const r = await run(
			[],
			stubGh([MAP, { number: 144, parent: 96, labels: ["wayfinder:map"] }]),
		);
		expect(r.status).toBe(0);
	});

	it("ignores a closed child", async () => {
		const r = await run(
			[],
			stubGh([MAP, { number: 138, parent: 96, state: "closed" }]),
		);
		expect(r.status).toBe(0);
	});

	it("ignores an issue with no parent", async () => {
		const r = await run([], stubGh([MAP, { number: 139 }]));
		expect(r.status).toBe(0);
	});

	it("ignores a child whose parent is not a map", async () => {
		const r = await run(
			[],
			stubGh([
				{ number: 50, labels: ["kind:ticket"] },
				{ number: 140, parent: 50 },
			]),
		);
		expect(r.status).toBe(0);
	});
});

describe("children of a spec", () => {
	it("flags a child of a kind:spec with no kind:ticket, naming the issue", async () => {
		const r = await run(
			[],
			stubGh([
				{ number: 51, labels: ["kind:spec", "takes:to-tickets"] },
				{ number: 141, parent: 51, labels: ["Tech & Stack"] },
			]),
		);
		expect(r.status).toBe(1);
		expect(r.out).toContain("#141");
		expect(r.out).toContain("kind:ticket");
	});

	it("stays silent when the child carries kind:ticket", async () => {
		const r = await run(
			[],
			stubGh([
				{ number: 51, labels: ["kind:spec", "takes:to-tickets"] },
				{ number: 142, parent: 51, labels: ["kind:ticket"] },
			]),
		);
		expect(r.status).toBe(0);
	});
});

describe("the takes: label", () => {
	it("flags an open issue carrying no takes: at all", async () => {
		const r = await run([], stubGh([{ number: 200, noTakes: true }]));
		expect(r.status).toBe(1);
		expect(r.out).toContain("NO-TAKES");
		expect(r.out).toContain("#200");
	});

	it("flags an open issue carrying two", async () => {
		const r = await run(
			[],
			stubGh([{ number: 201, labels: ["takes:implement", "takes:wayfinder"] }]),
		);
		expect(r.status).toBe(1);
		expect(r.out).toContain("MANY-TAKES");
		expect(r.out).toContain("takes:implement, takes:wayfinder");
	});

	it("stays silent on exactly one", async () => {
		const r = await run(
			[],
			stubGh([{ number: 202, labels: ["takes:triage"] }]),
		);
		expect(r.status).toBe(0);
	});

	it("checks a standalone issue, which the family rules skip", async () => {
		const r = await run([], stubGh([{ number: 203, noTakes: true }]));
		expect(r.out).toContain("#203");
		expect(r.out).not.toContain("UNLABELLED");
	});

	it("ignores a closed issue, whose disposition can no longer be typed", async () => {
		const r = await run(
			[],
			stubGh([{ number: 204, noTakes: true, state: "closed" }]),
		);
		expect(r.status).toBe(0);
	});

	it("ignores a pull request", async () => {
		const r = await run(
			[],
			stubGh([{ number: 205, noTakes: true, pull_request: {} }]),
		);
		expect(r.status).toBe(0);
	});
});

describe("a takes: contradicted by the issue's own kind", () => {
	it("flags takes:implement on a spec as CONTRADICTED, naming the issue", async () => {
		const r = await run(
			[],
			stubGh([{ number: 210, labels: ["kind:spec", "takes:implement"] }]),
		);
		expect(r.status).toBe(1);
		expect(r.out).toContain("CONTRADICTED");
		expect(r.out).toContain("#210");
	});

	it("flags takes:to-spec on a spec, naming the issue", async () => {
		const r = await run(
			[],
			stubGh([{ number: 211, labels: ["kind:spec", "takes:to-spec"] }]),
		);
		expect(r.status).toBe(1);
		expect(r.out).toContain("#211");
	});

	it("leaves takes:to-tickets on a ticket alone", async () => {
		const r = await run(
			[],
			stubGh([{ number: 212, labels: ["kind:ticket", "takes:to-tickets"] }]),
		);
		expect(r.status).toBe(0);
	});

	it("flags takes:human on a manual-finding as CONTRADICTED, naming the issue (mantahostels#2810, mantahostels#3146)", async () => {
		const r = await run(
			[],
			stubGh([{ number: 218, labels: ["manual-finding", "takes:human"] }]),
		);
		expect(r.status).toBe(1);
		expect(r.out).toContain("CONTRADICTED");
		expect(r.out).toContain("#218");
		expect(r.out).toContain("manual-finding");
	});

	it("leaves a manual-finding on takes:implement alone", async () => {
		const r = await run(
			[],
			stubGh([{ number: 219, labels: ["manual-finding", "takes:implement"] }]),
		);
		expect(r.status).toBe(0);
	});

	it("leaves takes:human alone where nothing contradicts it", async () => {
		const r = await run(
			[],
			stubGh([{ number: 220, labels: ["takes:human"], body: OUTSIDE_BODY }]),
		);
		expect(r.status).toBe(0);
	});

	it("flags takes:children on a map while a step of its route is open, naming the issue", async () => {
		const r = await run(
			[],
			stubGh([
				{ number: 213, labels: ["wayfinder:map", "takes:children"] },
				{
					number: 214,
					parent: 213,
					labels: ["wayfinder:task", "takes:wayfinder"],
				},
			]),
		);
		expect(r.status).toBe(1);
		expect(r.out).toContain("#213");
		expect(r.out).toContain("wayfinder:map");
	});

	it("leaves takes:children on an exhausted map alone (#578)", async () => {
		const r = await run(
			[],
			stubGh([
				{ number: 217, labels: ["wayfinder:map", "takes:children"] },
				{ number: 218, parent: 217, labels: ["kind:brief", "takes:to-spec"] },
				{ number: 219, parent: 217, labels: ["kind:spec", "takes:children"] },
				{
					number: 220,
					parent: 219,
					labels: ["kind:ticket", "takes:implement"],
				},
			]),
		);
		expect(r.out).not.toContain("CONTRADICTED");
		expect(r.status).toBe(0);
	});

	it("leaves takes:children on a map whose only open child is a build alone (#7431)", async () => {
		const r = await run(
			[],
			stubGh([
				{ number: 230, labels: ["wayfinder:map", "takes:children"] },
				{
					number: 231,
					parent: 230,
					labels: ["wayfinder:task", "kind:ticket", "takes:implement"],
				},
			]),
		);
		expect(r.out).not.toContain("CONTRADICTED");
		expect(r.status).toBe(0);
	});

	it("flags takes:wayfinder on a map whose only open child is a build, as CONTRADICTED (#7431)", async () => {
		const r = await run(
			[],
			stubGh([
				{ number: 232, labels: ["wayfinder:map", "takes:wayfinder"] },
				{
					number: 233,
					parent: 232,
					labels: ["wayfinder:task", "kind:ticket", "takes:implement"],
				},
			]),
		);
		expect(r.out).toContain("CONTRADICTED");
		expect(r.out).toContain("#232");
		expect(r.status).toBe(1);
	});

	it("leaves takes:wayfinder on a map whose open children are a build and an unlabelled child alone (#7431)", async () => {
		const r = await run(
			[],
			stubGh([
				{ number: 235, labels: ["wayfinder:map", "takes:wayfinder"] },
				{
					number: 236,
					parent: 235,
					labels: ["wayfinder:task", "kind:ticket", "takes:implement"],
				},
				{ number: 237, parent: 235, labels: ["takes:triage"] },
			]),
		);
		expect(r.out).not.toContain("CONTRADICTED");
		expect(r.out).toContain("#237");
		expect(r.status).toBe(1);
	});

	it("leaves takes:wayfinder on a map with no open child alone, a map still to chart (#7431)", async () => {
		const r = await run(
			[],
			stubGh([{ number: 234, labels: ["wayfinder:map", "takes:wayfinder"] }]),
		);
		expect(r.out).not.toContain("CONTRADICTED");
		expect(r.status).toBe(0);
	});

	it("still flags an exhausted-looking map whose open child is a nested map, as CONTRADICTED", async () => {
		const r = await run(
			[],
			stubGh([
				{ number: 221, labels: ["wayfinder:map", "takes:children"] },
				{
					number: 222,
					parent: 221,
					labels: ["wayfinder:map", "takes:wayfinder"],
				},
			]),
		);
		expect(r.out).toContain("CONTRADICTED");
		expect(r.status).toBe(1);
	});

	it("leaves a map on takes:wayfinder alone", async () => {
		const r = await run(
			[],
			stubGh([{ number: 215, labels: ["wayfinder:map", "takes:wayfinder"] }]),
		);
		expect(r.status).toBe(0);
	});

	it("leaves a wayfinder:task taking /implement alone", async () => {
		const r = await run(
			[],
			stubGh([
				{ number: 216, labels: ["wayfinder:map"] },
				{
					number: 172,
					parent: 216,
					labels: ["wayfinder:task", "takes:implement"],
				},
			]),
		);
		expect(r.status).toBe(0);
	});
});

describe("a takes:human body saying what finishes it (#983)", () => {
	const act = "**Outside Claude Code:** email the hostel.";

	it("flags one whose Outside line passes but which has no Close-when line, as NO-CLOSE-WHEN, naming the issue and the founder-deliverable rule", async () => {
		const r = await run(
			[],
			stubGh([{ number: 225, labels: ["takes:human"], body: act }]),
		);
		expect(r.status).toBe(1);
		expect(r.out).toContain("NO-CLOSE-WHEN");
		expect(r.out).toContain("#225");
		expect(r.out).toContain("(scripts/lib/rule-text.sh founder-deliverable)");
	});

	it("names the template at the plugin root in an install (#1248)", async () => {
		const plugin = fs.mkdtempSync(path.join(os.tmpdir(), "labels-plugin-"));
		try {
			const r = await run(
				[],
				stubGh([{ number: 225, labels: ["takes:human"], body: act }]),
				{ WFC_SCRIPT_ROOT: plugin },
			);
			expect(r.status).toBe(1);
			expect(r.out).toContain(
				`(${plugin}/scripts/lib/rule-text.sh founder-deliverable)`,
			);
		} finally {
			fs.rmSync(plugin, { recursive: true, force: true });
		}
	});

	it("flags a bare marker with nothing after it, as NO-CLOSE-WHEN", async () => {
		const r = await run(
			[],
			stubGh([
				{
					number: 226,
					labels: ["takes:human"],
					body: `${act}\n\n**Close when:**  \n`,
				},
			]),
		);
		expect(r.out).toContain("NO-CLOSE-WHEN");
	});

	it("reports an Outside-line fault alone, never both", async () => {
		const r = await run(
			[],
			stubGh([
				{ number: 227, labels: ["takes:human"], body: "Fill the gaps." },
			]),
		);
		expect(r.out).toContain("NO-OUTSIDE-ACT");
		expect(r.out).not.toContain("NO-CLOSE-WHEN");
	});

	it("reports but gates nothing under --warn", async () => {
		const r = await run(
			["--warn"],
			stubGh([{ number: 228, labels: ["takes:human"], body: act }]),
		);
		expect(r.status).toBe(0);
		expect(r.out).toContain("NO-CLOSE-WHEN");
	});

	it("leaves every other takes: value without the line alone", async () => {
		const r = await run(
			[],
			stubGh([{ number: 229, labels: ["takes:implement"], body: act }]),
		);
		expect(r.out).not.toContain("NO-CLOSE-WHEN");
	});
});

describe("a takes:human body naming its outside act", () => {
	it("flags one with no Outside Claude Code line as NO-OUTSIDE-ACT, naming the issue and offering the line to add (mantahostels#3181)", async () => {
		const r = await run(
			[],
			stubGh([
				{ number: 221, labels: ["takes:human"], body: "Fill the gaps." },
			]),
		);
		expect(r.status).toBe(1);
		expect(r.out).toContain("NO-OUTSIDE-ACT");
		expect(r.out).toContain("#221");
		expect(r.out).toContain("add the line naming the act");
	});

	it("flags one with no body at all, as NO-OUTSIDE-ACT", async () => {
		const r = await run([], stubGh([{ number: 222, labels: ["takes:human"] }]));
		expect(r.status).toBe(1);
		expect(r.out).toContain("NO-OUTSIDE-ACT");
	});

	it("flags a bare marker that names no act, as the create guard does", async () => {
		const r = await run(
			[],
			stubGh([
				{
					number: 225,
					labels: ["takes:human"],
					body: "**Outside Claude Code:**  \nlater",
				},
			]),
		);
		expect(r.status).toBe(1);
		expect(r.out).toContain("#225");
	});

	it("leaves the line off any other takes: value alone", async () => {
		const r = await run(
			[],
			stubGh([{ number: 223, labels: ["takes:implement"], body: "x" }]),
		);
		expect(r.status).toBe(0);
	});

	it("flags the doc-map drain queue too, as NO-OUTSIDE-ACT, naming the issue (mantahostels#3555)", async () => {
		const r = await run(
			[],
			stubGh([
				{ number: 224, title: DRAIN_QUEUE_TITLE, labels: ["takes:human"] },
			]),
		);
		expect(r.status).toBe(1);
		expect(r.out).toContain("NO-OUTSIDE-ACT");
		expect(r.out).toContain("#224");
	});

	it("flags the roadmap ceiling census too, as NO-OUTSIDE-ACT, naming the issue (mantahostels#3555)", async () => {
		const r = await run(
			[],
			stubGh([
				{
					number: 226,
					title: ROADMAP_CENSUS_TITLE,
					labels: ["takes:human"],
				},
			]),
		);
		expect(r.status).toBe(1);
		expect(r.out).toContain("NO-OUTSIDE-ACT");
		expect(r.out).toContain("#226");
	});
});

describe("a takes:human whose Outside line names a prohibition", () => {
	it("flags #131's original line as BARRED-NOT-IMPOSSIBLE, not NO-OUTSIDE-ACT, naming the issue", async () => {
		const r = await run(
			[],
			stubGh([
				{
					number: 131,
					labels: ["takes:human"],
					body: "**Outside Claude Code:** Edit ~/.claude/statusline.sh, which sits outside this repository and no agent may write to.",
				},
			]),
		);
		expect(r.status).toBe(1);
		expect(r.out).toContain("BARRED-NOT-IMPOSSIBLE");
		expect(r.out).toContain("#131");
		expect(r.out).not.toContain("NO-OUTSIDE-ACT");
	});

	it("names the way out in its fix line", async () => {
		const r = await run(
			[],
			stubGh([
				{
					number: 131,
					labels: ["takes:human"],
					body: "**Outside Claude Code:** edit it, which no agent may write to.",
				},
			]),
		);
		expect(r.out).toContain("test -w");
		expect(r.out).toContain("takes:wayfinder");
		expect(r.out).toContain("takes:implement");
	});

	it.each([
		["a real act", "email the affiliate desk and ask for a partner key"],
		[
			"a location, not a bar",
			"sign up on the vendor site; the credentials live outside this repository",
		],
		[
			"a form's own rule",
			"submit the form; once submitted it may not be edited",
		],
		[
			"a counterparty's rule",
			"phone the bank and ask why the account is barred from transfers",
		],
	])("leaves %s alone", async (_, act) => {
		const r = await run(
			[],
			stubGh([
				{
					number: 242,
					labels: ["takes:human"],
					body: `**Outside Claude Code:** ${act}.`,
				},
			]),
		);
		expect(r.out).not.toContain("BARRED-NOT-IMPOSSIBLE");
	});
});

describe("a takes:human whose outside act produces a repo file", () => {
	it("flags a tool and a repo path as REPO-FILE-ACT, not NO-OUTSIDE-ACT, naming the issue", async () => {
		const r = await run(
			[],
			stubGh([{ number: 240, labels: ["takes:human"], body: REPO_FILE_BODY }]),
		);
		expect(r.status).toBe(1);
		expect(r.out).toContain("REPO-FILE-ACT");
		expect(r.out).toContain("#240");
		expect(r.out).not.toContain("NO-OUTSIDE-ACT");
	});

	it.each([
		["a backticked repo path alone", "edit `scripts/x.sh` by hand"],
		["a source filename alone", "redraw mark-final.svg at 2.85x"],
		["a file-producing tool alone", "lay the table out in a spreadsheet"],
		["a tool in lower case", "open it in figma"],
	])("flags %s as REPO-FILE-ACT", async (_, act) => {
		const r = await run(
			[],
			stubGh([
				{
					number: 241,
					labels: ["takes:human"],
					body: `**Outside Claude Code:** ${act}.`,
				},
			]),
		);
		expect(r.status).toBe(1);
		expect(r.out).toContain("REPO-FILE-ACT");
	});

	it.each([
		"in the Claude account settings for the `.claude` seat, pay to renew its 20x Max plan before it ends on 17 Sep 2026.",
		"submit the trade-licence renewal in the council portal as a sole trader, following the walkthrough above, with the founder's own ID details.",
		"email Bunkward from the founder's own mailbox, by the route recommended above, and log any reply here.",
		"send the supplier the written request for consent from the founder's own mailbox, once #85 has found a channel, and log the reply here.",
	])("leaves a real errand alone: %s", async (act) => {
		const r = await run(
			[],
			stubGh([
				{
					number: 245,
					labels: ["takes:human"],
					body: `**Outside Claude Code:** ${act}${CLOSE}`,
				},
			]),
		);
		expect(r.status).toBe(0);
	});

	it("leaves paying in a browser alone — an errand", async () => {
		const r = await run(
			[],
			stubGh([{ number: 242, labels: ["takes:human"], body: ERRAND_BODY }]),
		);
		expect(r.status).toBe(0);
		expect(r.out).not.toContain("REPO-FILE-ACT");
	});

	it("reads the Outside line only, never the rest of the body", async () => {
		const r = await run(
			[],
			stubGh([
				{
					number: 243,
					labels: ["takes:human"],
					body: `${ERRAND_BODY}\n\nContext: the result lands in \`docs/research/x.md\` later.`,
				},
			]),
		);
		expect(r.status).toBe(0);
	});

	it("leaves the line off any other takes: value alone", async () => {
		const r = await run(
			[],
			stubGh([
				{ number: 244, labels: ["takes:implement"], body: REPO_FILE_BODY },
			]),
		);
		expect(r.status).toBe(0);
	});
});

describe("a takes:human body against the shared table", () => {
	it.each(HUMAN_BODIES)("$reason", async ({ body, verdict }) => {
		const r = await run(
			[],
			stubGh([{ number: 246, labels: ["takes:human"], body }]),
		);
		if (verdict === "pass") {
			expect(r.status).toBe(0);
			return;
		}
		expect(r.status).toBe(1);
		expect(r.out).toContain(verdict);
		expect(r.out).toContain("#246");
		for (const other of [...FAULT_TAGS].filter((t) => t !== verdict))
			expect(r.out).not.toContain(other);
	});

	it("names both ways out of NOT-A-FOUNDER-ACT, and the relabel where neither holds, in its fix line", async () => {
		const r = await run(
			[],
			stubGh([
				{
					number: 247,
					labels: ["takes:human"],
					body: `**Outside Claude Code:** look up the dorm prices on the Bunkward site.${CLOSE}`,
				},
			]),
		);
		expect(r.out).toContain("name the act from the list");
		expect(r.out).toContain("add a `Tried:` list of at least 3 methods run");
		expect(r.out).toContain("relabel takes:implement");
	});
});

describe("a takes:human body handing the founder a `! gh ` step", () => {
	const ghStep = "\n\nRun:\n\n```\n! gh workflow run founder-notice.yml\n```";

	it("warns, without gating, as AGENT-STEP where the Outside line names no refused act", async () => {
		const r = await run(
			[],
			stubGh([
				{
					number: 251,
					labels: ["takes:human"],
					body: `**Outside Claude Code:** accept the sign-in request in the GitHub Mobile phone app.${ghStep}${CLOSE}`,
				},
			]),
		);
		expect(r.status).toBe(0);
		expect(r.out).toContain("AGENT-STEP");
		expect(r.out).toContain("#251");
	});

	it("stays silent where the Outside line names a refused act", async () => {
		const r = await run(
			[],
			stubGh([
				{
					number: 252,
					labels: ["takes:human"],
					body: `**Outside Claude Code:** install the plugin Claude Code's automatic permission check refused.${ghStep}${CLOSE}`,
				},
			]),
		);
		expect(r.status).toBe(0);
		expect(r.out).not.toContain("AGENT-STEP");
	});

	it("leaves a takes:implement body carrying the same step alone", async () => {
		const r = await run(
			[],
			stubGh([
				{
					number: 253,
					labels: ["takes:implement"],
					body: `Then run it.${ghStep}`,
				},
			]),
		);
		expect(r.out).not.toContain("AGENT-STEP");
	});
});

describe("a takes:human nobody has looked at", () => {
	const daysAgo = (n: number) =>
		new Date(Date.now() - n * 86_400_000).toISOString();

	it("warns, without gating, on one untouched for exactly 14 days as HUMAN-UNREVIEWED, offering a walk with the founder in chat as the way out", async () => {
		const r = await run(
			[],
			stubGh([
				{
					number: 227,
					labels: ["takes:human"],
					body: OUTSIDE_BODY,
					updated_at: daysAgo(14),
				},
			]),
		);
		expect(r.status).toBe(0);
		expect(r.out).toContain("HUMAN-UNREVIEWED");
		expect(r.out).toContain("untouched for 14 days");
		expect(r.out).toContain("a 403 names one permission");
		expect(r.out).toContain("walk it with the founder in chat");
	});

	it("stays silent on one touched 13 days ago", async () => {
		const r = await run(
			[],
			stubGh([
				{
					number: 228,
					labels: ["takes:human"],
					body: OUTSIDE_BODY,
					updated_at: daysAgo(13),
				},
			]),
		);
		expect(r.status).toBe(0);
		expect(r.out).not.toContain("HUMAN-UNREVIEWED");
	});

	it("leaves an old takes:implement alone", async () => {
		const r = await run(
			[],
			stubGh([
				{ number: 229, labels: ["takes:implement"], updated_at: daysAgo(40) },
			]),
		);
		expect(r.status).toBe(0);
		expect(r.out).not.toContain("HUMAN-UNREVIEWED");
	});

	it("warns HUMAN-UNREVIEWED on the two script-set shapes too, naming both issues (mantahostels#3555)", async () => {
		const r = await run(
			[],
			stubGh([
				{
					number: 230,
					title: DRAIN_QUEUE_TITLE,
					labels: ["takes:human"],
					body: OUTSIDE_BODY,
					updated_at: daysAgo(40),
				},
				{
					number: 231,
					title: ROADMAP_CENSUS_TITLE,
					labels: ["takes:human"],
					body: OUTSIDE_BODY,
					updated_at: daysAgo(40),
				},
			]),
		);
		expect(r.out).toContain("HUMAN-UNREVIEWED");
		expect(r.out).toContain("#230");
		expect(r.out).toContain("#231");
	});
});

describe("a stale takes:children", () => {
	it("flags a container whose last open child has closed, as STALE-CONTAINER, naming the issue", async () => {
		const r = await run(
			[],
			stubGh([
				{ number: 220, labels: ["takes:children"] },
				{ number: 221, parent: 220, state: "closed" },
			]),
		);
		expect(r.status).toBe(1);
		expect(r.out).toContain("STALE-CONTAINER");
		expect(r.out).toContain("#220");
	});

	it("flags one that never had a child at all, naming the issue", async () => {
		const r = await run(
			[],
			stubGh([{ number: 222, labels: ["takes:children"] }]),
		);
		expect(r.status).toBe(1);
		expect(r.out).toContain("#222");
	});

	it("leaves a container with an open child alone, raising no UNMARKED-CONTAINER either", async () => {
		const r = await run(
			[],
			stubGh([
				{ number: 223, labels: ["takes:children"] },
				{ number: 224, parent: 223 },
			]),
		);
		expect(r.status).toBe(0);
		expect(r.out).not.toContain("UNMARKED-CONTAINER");
	});

	it("warns without gating on open children and no takes:children, as UNMARKED-CONTAINER, naming the issue", async () => {
		const r = await run(
			[],
			stubGh([
				{ number: 230, labels: ["takes:implement"] },
				{ number: 231, parent: 230 },
			]),
		);
		expect(r.status).toBe(0);
		expect(r.out).toContain("UNMARKED-CONTAINER");
		expect(r.out).toContain("#230");
		expect(r.out).toContain("label it takes:children");
		expect(r.out).toContain("--replace-parent) or make it standalone");
	});

	it("stays silent on a map, which is never a container", async () => {
		const r = await run(
			[],
			stubGh([
				{ number: 232, labels: ["wayfinder:map", "takes:wayfinder"] },
				{ number: 233, parent: 232, labels: ["wayfinder:task"] },
			]),
		);
		expect(r.out).not.toContain("UNMARKED-CONTAINER");
	});

	it("still reports a ticketed takes:to-tickets spec", async () => {
		const r = await run(
			[],
			stubGh([
				{ number: 234, labels: ["takes:to-tickets"] },
				{ number: 235, parent: 234, labels: ["takes:implement"] },
			]),
		);
		expect(r.status).toBe(0);
		expect(r.out).toContain("UNMARKED-CONTAINER");
		expect(r.out).toContain("#234");
	});

	it("leaves a container whose only open child is in another repo", async () => {
		const r = await run(
			[],
			stubGh([{ number: 17, labels: ["takes:children"] }], {
				children: {
					17: [{ number: 3645, state: "open", repository_url: THERE }],
				},
			}),
		);
		expect(r.status).toBe(0);
		expect(r.out).not.toContain("STALE-CONTAINER");
	});

	it("flags it as STALE-CONTAINER once that child has closed, naming the issue", async () => {
		const r = await run(
			[],
			stubGh([{ number: 17, labels: ["takes:children"] }], {
				children: {
					17: [{ number: 3645, state: "closed", repository_url: THERE }],
				},
			}),
		);
		expect(r.status).toBe(1);
		expect(r.out).toContain("STALE-CONTAINER");
		expect(r.out).toContain("#17");
	});

	it("never counts a local child of another repo's #17 as a child of local #17", async () => {
		const stub = stubGh([
			{ number: 17, labels: ["takes:children"], repository_url: HERE },
			{
				number: 30,
				repository_url: HERE,
				parent_issue_url: `${THERE}/issues/17`,
			},
		]);
		const r = await run([], stub);
		expect(r.status).toBe(1);
		expect(r.out).toContain("STALE-CONTAINER");
		expect(r.out).toContain("#17");
		expect(r.out).toContain("0 of them with a parent");
	});

	it("reports no STALE-CONTAINER on sub-issues it could not read", async () => {
		const r = await run(
			[],
			stubGh([{ number: 17, labels: ["takes:children"] }], {
				children: { 17: "fail" },
			}),
		);
		expect(r.status).toBe(0);
		expect(r.out).not.toContain("STALE-CONTAINER");
		expect(r.out).toContain("CHILDREN-UNREADABLE");
		expect(r.out).toContain("HTTP 404");
	});

	it("SKIPs, reporting no STALE-CONTAINER, when GitHub goes unreachable on its read", async () => {
		const r = await run(
			[],
			stubGh([{ number: 17, labels: ["takes:children"] }], {
				children: { 17: "unreachable" },
			}),
		);
		expect(r.status).toBe(0);
		expect(r.out).toContain("SKIP");
		expect(r.out).not.toContain("STALE-CONTAINER");
	});

	it("does not count a closed child as keeping it live", async () => {
		const r = await run(
			[],
			stubGh([
				{ number: 225, labels: ["takes:children"] },
				{ number: 226, parent: 225 },
				{ number: 227, parent: 225, state: "closed" },
			]),
		);
		expect(r.status).toBe(0);
	});
});

describe("a brief still holding its spec (#609)", () => {
	const brief = { number: 240, labels: ["kind:brief", "takes:children"] };

	it("reports an open brief with an open spec child, naming the fix", async () => {
		const r = await run(
			[],
			stubGh([
				brief,
				{ number: 241, parent: 240, labels: ["kind:spec", "takes:to-tickets"] },
			]),
		);
		expect(r.status).toBe(0);
		expect(r.out).toContain("SPECCED-BRIEF");
		expect(r.out).toContain("#240");
		expect(r.out).toContain("node scripts/promote-spec.js 240");
	});

	it("names the hand fix where the brief holds two specs", async () => {
		const r = await run(
			[],
			stubGh([
				brief,
				{ number: 246, parent: 240, labels: ["kind:spec", "takes:to-tickets"] },
				{ number: 247, parent: 240, labels: ["kind:spec", "takes:to-tickets"] },
			]),
		);
		expect(r.out).toContain("2 open kind:spec children");
	});

	it("stays silent on a spec under anything but a brief", async () => {
		const r = await run(
			[],
			stubGh([
				{ number: 248, labels: ["wayfinder:map", "takes:children"] },
				{ number: 249, parent: 248, labels: ["kind:spec", "takes:to-tickets"] },
			]),
		);
		expect(r.out).not.toContain("SPECCED-BRIEF");
	});

	it("stays silent on a brief whose only child is no spec", async () => {
		const r = await run(
			[],
			stubGh([brief, { number: 242, parent: 240, labels: ["kind:ticket"] }]),
		);
		expect(r.out).not.toContain("SPECCED-BRIEF");
	});

	it("stays silent on a brief whose spec child has closed", async () => {
		const r = await run(
			[],
			stubGh([
				{ number: 243, labels: ["kind:brief", "takes:triage"] },
				{ number: 244, parent: 243, labels: ["kind:spec"], state: "closed" },
			]),
		);
		expect(r.out).not.toContain("SPECCED-BRIEF");
	});

	it("stays silent on a closed brief", async () => {
		const r = await run(
			[],
			stubGh([
				{ ...brief, state: "closed" },
				{ number: 245, parent: 240, labels: ["kind:spec", "takes:to-tickets"] },
			]),
		);
		expect(r.out).not.toContain("SPECCED-BRIEF");
	});
});

describe("reporting discipline", () => {
	it("never exits non-zero under --warn", async () => {
		const r = await run(["--warn"], stubGh([MAP, { number: 135, parent: 96 }]));
		expect(r.status).toBe(0);
		expect(r.out).toContain("WARN");
	});

	it("is BROKEN on an issue row with no state (#6093), against never exits non-zero under --warn", async () => {
		const r = await run(
			[],
			stubGh([MAP, { number: 135, parent: 96, noState: true }]),
		);
		expect(r.status).toBe(2);
		expect(r.out).toContain(
			"BROKEN: GitHub answered, but the answer was malformed (the open issues: row 1: field state is not a string)",
		);
	});

	it("says nothing on stdout under --notify when every issue is labelled", async () => {
		const r = await run(["--notify"], stubGh([{ number: 230 }]));
		expect(r.status).toBe(0);
		expect(r.stdout).toBe("");
	});

	it("still names the faulting issue on stdout under --notify", async () => {
		const r = await run(["--notify"], stubGh([{ number: 230, noTakes: true }]));
		expect(r.stdout).toContain("230");
	});

	const backlog = Array.from({ length: 40 }, (_, n) => ({
		number: 500 + n,
		noTakes: true,
	}));
	const named = (text: string) =>
		backlog.filter((i) => text.includes(`#${i.number}`)).length;

	it("caps the named offenders under --notify and counts the remainder", async () => {
		const r = await run(["--notify"], stubGh(backlog));
		expect(named(r.stdout)).toBe(3);
		expect(r.stdout).toContain("and 37 more");
	});

	it("names every offender when not under --notify", async () => {
		const r = await run([], stubGh(backlog));
		expect(named(r.out)).toBe(40);
		expect(r.out).not.toContain("and 37 more");
	});

	it("holds stdout under 2 KB with faults of both kinds in the backlog", async () => {
		const r = await run(
			["--notify"],
			stubGh([MAP, ...backlog.map((i) => ({ ...i, parent: 96 }))]),
		);
		expect(r.stdout.length).toBeLessThan(2048);
	});

	it("names the gating faults before the warning ones under --notify", async () => {
		const r = await run(
			["--notify"],
			stubGh([
				{ number: 400 },
				{ number: 401, parent: 400 },
				{ number: 402 },
				{ number: 403, parent: 402 },
				{ number: 404 },
				{ number: 405, parent: 404 },
				{ number: 600, noTakes: true },
			]),
		);
		expect(r.stdout).toContain("#600");
	});

	it("exits 0 under --notify even on a finding, so a session start is never blocked", async () => {
		const r = await run(["--notify"], stubGh([{ number: 230, noTakes: true }]));
		expect(r.status).toBe(0);
	});

	it("skips rather than reports clear when gh is unavailable", async () => {
		const r = await run([], stubGh([], { failing: true }));
		expect(r.status).toBe(0);
		expect(r.out).toContain("SKIP");
		expect(r.out).not.toContain("OK:");
	});

	it("emits machine-readable findings under --json", async () => {
		const r = await run(["--json"], stubGh([MAP, { number: 135, parent: 96 }]));
		expect(r.status).toBe(1);
		const parsed = JSON.parse(r.out);
		expect(parsed.unlabelledCount).toBe(1);
		expect(parsed.unlabelled[0].number).toBe(135);
	});

	it("carries the takes: faults into --json too", async () => {
		const r = await run(["--json"], stubGh([{ number: 230, noTakes: true }]));
		const parsed = JSON.parse(r.out);
		expect(parsed.takesFaultCount).toBe(1);
		expect(parsed.takesFaults[0]).toMatchObject({
			number: 230,
			tag: "NO-TAKES",
		});
	});

	it("issues no gh call that could write", async () => {
		const stub = stubGh([{ number: 231, noTakes: true }]);
		await run([], stub);
		const calls = fs.readFileSync(stub.callLog, "utf8");
		expect(calls).not.toMatch(/--method|-X (POST|PATCH|PUT|DELETE)|issue edit/);
	});

	it("ignores pull requests", async () => {
		const r = await run(
			[],
			stubGh([MAP, { number: 143, parent: 96, pull_request: {} }]),
		);
		expect(r.status).toBe(0);
	});
});

describe("what it asks GitHub for", () => {
	const stubByState = (issues: Issue[]) => {
		const rows = issues.map(rowOf);
		const closedWith = (label: string) =>
			buildPage(
				"issuesPage",
				rows.filter(
					(r) => r.state === "closed" && r.labels.some((l) => l.name === label),
				),
			);
		const callLog = path.join(dir, "calls.log");
		const routes: Record<string, RouteAnswer> = {
			"*state=all*": GH_NOT_FOUND,
			"*labels=wayfinder:map*": closedWith("wayfinder:map"),
			"*labels=kind:spec*": closedWith("kind:spec"),
			"*state=open*": buildPage(
				"issuesPage",
				rows.filter((r) => r.state === "open"),
			),
			...NO_EDGES,
		};
		return { ...stubGhRoutes(dir, routes, { log: callLog }), callLog };
	};

	it("never reads the whole tracker", async () => {
		const stub = stubByState([
			MAP,
			{ number: 150, parent: 96, labels: ["wayfinder:task"] },
		]);
		const r = await run([], stub);
		expect(r.status).toBe(0);
		expect(fs.readFileSync(stub.callLog, "utf8")).not.toContain("state=all");
	});

	it("still catches a child whose parent map has closed", async () => {
		const stub = stubByState([
			{ ...MAP, state: "closed" },
			{ number: 151, title: "orphaned by a closed map", parent: 96 },
		]);
		const r = await run([], stub);
		expect(r.status).toBe(1);
		expect(r.out).toContain("UNLABELLED");
		expect(r.out).toContain("#151");
	});

	it("asks for no closed rows at all when every parent is already open", async () => {
		const stub = stubByState([
			MAP,
			{ number: 152, parent: 96, labels: ["wayfinder:task"] },
		]);
		const r = await run([], stub);
		expect(r.status).toBe(0);
		expect(fs.readFileSync(stub.callLog, "utf8")).not.toContain("state=closed");
	});
});

describe("a gate whose condition is the founder typing a command (#411)", () => {
	const gated = (condition: string) =>
		`**Gated on:** ${condition} — abandon if: the map is abandoned`;

	it("flags #388's original line and names the relabel", async () => {
		const r = await run(
			[],
			stubGh([
				{
					number: 388,
					labels: ["wayfinder:map", "takes:wayfinder"],
					body: gated(
						"the founder types `/to-spec 388` (the skill refuses a model call)",
					),
				},
			]),
		);
		expect(r.status).toBe(1);
		expect(r.out).toContain("COMMAND-GATE");
		expect(r.out).toContain("#388");
		expect(r.out).toContain("relabel takes:to-spec");
	});

	it("flags a command no takes: value names, without inventing a label", async () => {
		fs.mkdirSync(path.join(dir, ".claude", "commands"), { recursive: true });
		fs.writeFileSync(
			path.join(dir, ".claude", "commands", "card-close.md"),
			"",
		);
		const r = await run(
			[],
			stubGh([{ number: 389, body: gated("the founder runs /card-close") }]),
		);
		expect(r.status).toBe(1);
		expect(r.out).toContain("COMMAND-GATE");
		expect(r.out).toContain("give it the takes: value of the command");
		expect(r.out).not.toContain("takes:card-close");
	});

	it("leaves a malformed gate alone, which holds nothing", async () => {
		const r = await run(
			[],
			stubGh([
				{ number: 390, body: "**Gated on:** the founder types /implement" },
			]),
		);
		expect(r.status).toBe(0);
	});

	it("leaves a path or a product route alone", async () => {
		const r = await run(
			[],
			stubGh([
				{
					number: 394,
					body: gated("the founder runs the export to /tmp/dump"),
				},
				{ number: 395, body: gated("the founder launches /book on staging") },
			]),
		);
		expect(r.status).toBe(0);
	});

	it("reads the command case-blind", async () => {
		const r = await run(
			[],
			stubGh([{ number: 396, body: gated("the founder types /To-Spec 396") }]),
		);
		expect(r.out).toContain("relabel takes:to-spec");
	});

	it("leaves a data condition alone", async () => {
		const r = await run(
			[],
			stubGh([
				{
					number: 391,
					body: gated("the founder has signed the Supabase DPA"),
				},
			]),
		);
		expect(r.status).toBe(0);
	});

	it("leaves a path in the condition alone", async () => {
		const r = await run(
			[],
			stubGh([
				{
					number: 392,
					body: gated("the founder runs the audit and docs/x.md lands"),
				},
			]),
		);
		expect(r.status).toBe(0);
	});

	it("ignores a command named outside any gate line", async () => {
		const r = await run(
			[],
			stubGh([{ number: 393, body: "The founder types /to-spec 393 later." }]),
		);
		expect(r.status).toBe(0);
	});
});

describe("a gate judge override on the body (#4970)", () => {
	const line = OVERRIDE_LINE;
	const report = async (body: string, state = "open") =>
		(await run([], stubGh([{ number: 451, state, body }]))).out;

	it("warns on an open issue carrying one, quoting its reason", async () => {
		const out = await report(`Build it.\n\n${line}\n`);
		expect(out).toContain("GATE-JUDGE-OVERRIDE");
		expect(out).toContain("#451");
		expect(out).toContain(`"${OVERRIDE_REASON}"`);
		expect(out).not.toContain("NO-GATE-BASIS");
	});

	it("raises none on a closed issue, an empty line or one in a fence", async () => {
		expect(await report(line, "closed")).not.toContain("GATE-JUDGE-OVERRIDE");
		expect(await report("**Gate judge override:**\n")).not.toContain(
			"GATE-JUDGE-OVERRIDE",
		);
		expect(await report(`\`\`\`\n${line}\n\`\`\`\n`)).not.toContain(
			"GATE-JUDGE-OVERRIDE",
		);
	});

	const key = overrideFingerprint(OVERRIDE_REASON);
	const reviewed = `**Gate judge override reviewed:** ${key} — 2026-11-23 — #251`;

	it("keys a reason to a fixed 8-hex digest, blind to whitespace (#5673)", () => {
		expect(key).toBe("6664daf1");
		expect(
			overrideFingerprint(` ${OVERRIDE_REASON.replace(/ /g, "  \t")} `),
		).toBe(key);
	});

	it("names the reviewed line to add, keyed to the reason (#5673)", async () => {
		const out = await report(`${line}\n`);
		expect(out).toContain(`**Gate judge override reviewed:** ${key} — <date>`);
	});

	it("raises none once a reviewed line records the reason's key (#5673)", async () => {
		expect(await report(`${line}\n${reviewed}\n`)).not.toContain(
			"GATE-JUDGE-OVERRIDE",
		);
	});

	it("warns again once the reason is edited after its review (#5673)", async () => {
		const out = await report(
			`**Gate judge override:** ${OVERRIDE_REASON}, and more\n${reviewed}\n`,
		);
		expect(out).toContain("GATE-JUDGE-OVERRIDE");
		expect(out).toContain("does not match this reason");
	});

	it("still warns on a reviewed line in a fence or with no date and source (#5673)", async () => {
		expect(await report(`${line}\n\`\`\`\n${reviewed}\n\`\`\`\n`)).toContain(
			"GATE-JUDGE-OVERRIDE",
		);
		expect(
			await report(`${line}\n**Gate judge override reviewed:** ${key}\n`),
		).toContain("GATE-JUDGE-OVERRIDE");
	});
});

describe("a gate line with no basis (#577)", () => {
	const until = "**Gated until:** 2099-01-01 — waiting on the data";
	const on = "**Gated on:** 4 weeks of data — abandon if: the map is abandoned";
	const basis =
		"**Gate basis:** #12 measured the weekly export, so 4 weeks is the first sample";
	const faulted = async (body: string) => {
		const r = await run([], stubGh([{ number: 450, body }]));
		return { r, fault: r.out.includes("NO-GATE-BASIS") };
	};

	it("warns on a Gated until line with none, naming the line to add", async () => {
		const { r, fault } = await faulted(until);
		expect(fault).toBe(true);
		expect(r.status).toBe(0);
		expect(r.out).toContain("#450");
		expect(r.out).toContain("**Gate basis:**");
		expect(r.out).toContain("beneath the Gated until line");
	});

	it("warns on a Gated on line with none", async () => {
		const { r, fault } = await faulted(on);
		expect(fault).toBe(true);
		expect(r.status).toBe(0);
		expect(r.out).toContain("beneath the Gated on line");
	});

	it("warns on a basis whose own figures do not give its window (#5406)", async () => {
		const fisher = (n: number) =>
			`**Gated on:** ${n} boots with no leap — abandon if: the machine leaves WSL2\n**Gate basis:** baseline 3/30 boots (10.0%, #4081); target the baseline point; 95% one-sided, one-sided Fisher; pass = 0 leaps in n = ${n} boots`;
		const { r, fault } = await faulted(fisher(107));
		expect(fault).toBe(true);
		expect(r.out).toContain("it states n = 107");
		expect(r.out).toContain("gives n = 50");
		expect(r.out).toContain(
			"re-gate to the window the basis's own figures give, or correct the figures",
		);
		expect((await faulted(fisher(50))).fault).toBe(false);
	});

	it("raises one WARN for two faults worded alike, not one each", async () => {
		const line =
			"**Gate basis:** baseline 3/30 boots (10.0%, #4081); target the baseline point; 95% one-sided, one-sided Fisher; pass = 0 leaps in n = 107 boots";
		const { r } = await faulted(
			`**Gated on:** 107 boots with no leap — abandon if: the machine leaves WSL2\n${line}\n\n${line}`,
		);
		expect(r.status).toBe(0);
		expect(r.out.split("it states n = 107")).toHaveLength(2);
		expect(
			r.out.split(
				"re-gate to the window the basis's own figures give, or correct the figures",
			),
		).toHaveLength(2);
	});

	it("warns on a date gate that lapses before its own moment, until the date that holds has passed (#6365)", async () => {
		const lapse = (d: string) =>
			`**Gated until:** ${d} — ends ${d}T02:38Z\n**Gate basis:** #12 measured the weekly export`;
		const { r, fault } = await faulted(lapse("2099-01-01"));
		expect(fault).toBe(true);
		expect(r.out).toContain(
			"`**Gated until:**` date lapses at its WITA day's start, before the moment it names",
		);
		expect(r.out).toContain("no earlier than 2099-01-02");
		expect(r.out).toContain(
			"re-gate to the date that holds, or to a `**Gated on:**` line with a time check",
		);
		expect((await faulted(lapse("2020-01-01"))).fault).toBe(false);
	});

	it("passes either gate carrying a basis", async () => {
		expect((await faulted(`${until}\n${basis}`)).fault).toBe(false);
		expect((await faulted(`${on}\n${basis}`)).fault).toBe(false);
	});

	it("warns on a window the basis does not name, naming the window (#4946)", async () => {
		const { r, fault } = await faulted(
			`${on}\n**Gate basis:** #12 ruled 2 weeks`,
		);
		expect(fault).toBe(true);
		expect(r.status).toBe(0);
		expect(r.out).toContain(
			'writes the window "4 weeks", which its `**Gate basis:**` does not name',
		);
		expect(r.out).not.toContain("with no warrant");
	});

	it("warns on a basis with no warrant, quoting it, its own number no warrant (#4946)", async () => {
		const { r, fault } = await faulted(
			`${on}\n**Gate basis:** #450 asks for 4 weeks`,
		);
		expect(fault).toBe(true);
		expect(r.status).toBe(0);
		expect(r.out).toContain(
			'`**Gate basis:**` with no warrant — "#450 asks for 4 weeks"',
		);
		expect(r.out).toContain(
			"one of the three warrants in docs/agents/issue-tracker.md §Gating an issue",
		);
		expect(r.out).not.toContain("does not name");
	});

	describe("whose basis only cites another issue (#5007)", () => {
		const CitedOn = { WFC_GATE_CITED: "" };
		const Count =
			"**Gate basis:** 4 weeks: baseline 27/449 attempts (6.0%, `jq`); pass = 0 refusals in 69 attempts a week";
		beforeEach(() => {
			fs.mkdirSync(path.join(dir, ".claude"), { recursive: true });
			fs.writeFileSync(
				path.join(dir, ".claude", "workflow-core.json"),
				JSON.stringify({ contract: 1, tracker: "o/r" }),
			);
		});
		const graphqlCalls = (log: string) =>
			fs
				.readFileSync(log, "utf8")
				.split("\n")
				.filter((l) => l.includes("issueOrPullRequest")).length;

		it("warns where the cited issue has no basis, naming it, reading every gate's citations in one call", async () => {
			const stub = stubGh(
				[
					{ number: 450, body: `${on}\n${basis}` },
					{ number: 451, body: `${on}\n**Gate basis:** #13 set the 4 weeks` },
				],
				{
					cited: { "o/r": { 12: { body: "No basis." }, 13: { body: Count } } },
				},
			);
			const r = await run([], stub, CitedOn);
			expect(r.status).toBe(0);
			expect(r.out).toContain(
				`\`**Gate basis:**\` with no warrant — "${basis.replace("**Gate basis:** ", "")}" (it cites #12, which has no \`**Gate basis:**\` line)`,
			);
			expect(r.out).not.toMatch(
				/#451[^\n]*NO-GATE-BASIS|NO-GATE-BASIS[^\n]*#451/,
			);
			expect(graphqlCalls(stub.callLog)).toBe(1);
		});

		it("says which cited issues went unread, judging their bases on form", async () => {
			const r = await run(
				[],
				stubGh([{ number: 450, body: `${on}\n${basis}` }]),
				CitedOn,
			);
			expect(r.out).toContain("Unread: the issues open gates' bases cite (");
			expect(r.out).toContain(
				"): o/r#12, so a basis whose only warrant is one of them was judged on its form alone.",
			);
			expect(r.out).not.toContain("NO-GATE-BASIS");
		});
	});

	it("raises no basis fault on a closed issue", async () => {
		const r = await run(
			[],
			stubGh([{ number: 450, state: "closed", body: on }]),
		);
		expect(r.out).not.toContain("NO-GATE-BASIS");
	});

	it("warns on an empty basis", async () => {
		const { r, fault } = await faulted(`${until}\n**Gate basis:**   `);
		expect(fault).toBe(true);
		expect(r.status).toBe(0);
	});

	it("warns where the only basis is quoted in a fenced block", async () => {
		const { r, fault } = await faulted(`${on}\n\n\`\`\`\n${basis}\n\`\`\``);
		expect(fault).toBe(true);
		expect(r.status).toBe(0);
	});

	it("raises no basis fault on a date gate quoted in a fenced block (#612)", async () => {
		expect((await faulted(`\`\`\`\n${until}\n\`\`\``)).fault).toBe(false);
	});

	it("raises no basis fault on a malformed gate line", async () => {
		expect((await faulted("**Gated until:** someday")).fault).toBe(false);
		expect((await faulted("**Gated on:** 4 weeks of data")).fault).toBe(false);
	});

	it("raises no basis fault on a body carrying both gate markers", async () => {
		expect((await faulted(`${until}\n${on}`)).fault).toBe(false);
	});

	it("says nothing where there is no gate", async () => {
		expect((await faulted("Plain body.")).fault).toBe(false);
	});
});

describe("a ticket left Blocked in a comment alone (#2309)", () => {
	const Blocked =
		"**Blocked** — the adopters have not bumped their pin, so nothing to test yet.";
	const Gate =
		"**Gated on:** every adopter pins v1.3.16 — check: node scripts/adopter-pins.js — abandon if: the offers are withdrawn\n**Gate basis:** each pin bump is its own ticket, so the last to land sets it";
	const flagged = async (
		issue: Omit<Issue, "number">,
		others: Issue[] = [],
		foreign: Record<number, string> = {},
	) => {
		const r = await run(
			[],
			stubGh([{ ...issue, number: 520 }, ...others], { foreign }),
		);
		return { r, fault: r.out.includes("PROSE-BLOCKED") };
	};

	it("warns where the latest comment opens **Blocked and nothing gates it, naming both remedies", async () => {
		const { r, fault } = await flagged({ comments: ["Started.", Blocked] });
		expect(fault).toBe(true);
		expect(r.status).toBe(0);
		expect(r.out).toContain("#520");
		expect(r.out).toContain("native blocked-by edge");
		expect(r.out).toContain("**Gated on:**");
		expect(r.out).toContain("waiting:external is not a gate");
	});

	it("warns where every native blocker has closed", async () => {
		expect(
			(
				await flagged({
					comments: [Blocked],
					blockers: [{ number: 7, state: "closed" }],
				})
			).fault,
		).toBe(true);
	});

	it("stays silent where an open native blocker holds it", async () => {
		expect(
			(
				await flagged({
					comments: [Blocked],
					blockers: [
						{ number: 7, state: "closed" },
						{ number: 8, state: "open" },
					],
				})
			).fault,
		).toBe(false);
	});

	it("stays silent where the body names an open prose blocker (#3262)", async () => {
		expect(
			(
				await flagged({ comments: [Blocked], body: "**Blocked on** #8" }, [
					{ number: 8 },
				])
			).fault,
		).toBe(false);
	});

	it("warns where every prose blocker has closed", async () => {
		expect(
			(await flagged({ comments: [Blocked], body: "**Blocked on** #8" })).fault,
		).toBe(true);
	});

	it("stays silent where another repo's prose blocker is open", async () => {
		const { r, fault } = await flagged(
			{ comments: [Blocked], body: "**Blocked on** acme/lib#4" },
			[],
			{ 4: "open" },
		);
		expect(fault).toBe(false);
		expect(r.out).not.toContain("BLOCKED-UNREADABLE");
	});

	it("warns where another repo's prose blocker has closed", async () => {
		expect(
			(
				await flagged(
					{ comments: [Blocked], body: "**Blocked on** acme/lib#4" },
					[],
					{
						4: "closed",
					},
				)
			).fault,
		).toBe(true);
	});

	it("warns BLOCKED-UNREADABLE where another repo's prose blocker will not read", async () => {
		const { r, fault } = await flagged(
			{ comments: [Blocked], body: "**Blocked on** acme/lib#4" },
			[],
			{ 4: "fail" },
		);
		expect(fault).toBe(false);
		expect(r.out).toContain("BLOCKED-UNREADABLE");
		expect(r.status).toBe(0);
		expect(r.out).toContain("acme/lib#4");
		expect(r.out).toContain("gh issue view 4 --repo acme/lib");
	});

	it("stays silent where one foreign prose blocker will not read but another is open", async () => {
		const { r, fault } = await flagged(
			{ comments: [Blocked], body: "**Blocked on** acme/lib#4, acme/lib#5" },
			[],
			{ 4: "fail", 5: "open" },
		);
		expect(fault).toBe(false);
		expect(r.out).not.toContain("BLOCKED-UNREADABLE");
	});

	const Here = "https://api.github.com/repos/acme/app";
	it("judges an own-repo qualified prose blocker against the open list, reading nothing (#3271)", async () => {
		const open = await flagged(
			{
				comments: [Blocked],
				body: "**Blocked on** acme/app#8",
				repository_url: Here,
			},
			[{ number: 8, repository_url: Here }],
		);
		expect(open.fault).toBe(false);
		const closed = await flagged({
			comments: [Blocked],
			body: "**Blocked on** acme/app#8",
			repository_url: Here,
		});
		expect(closed.fault).toBe(true);
		const calls = fs.readFileSync(path.join(dir, "calls.log"), "utf8");
		expect(calls).not.toContain("repos/acme/app/issues/8");
	});

	it("stays silent where a gate line holds it", async () => {
		expect((await flagged({ comments: [Blocked], body: Gate })).fault).toBe(
			false,
		);
	});

	it("stays silent where a Gated on line lacks its basis, as the shortlist skips on it", async () => {
		const bare = Gate.split("\n")[0] ?? "";
		expect((await flagged({ comments: [Blocked], body: bare })).fault).toBe(
			false,
		);
	});

	it("stays silent where the Blocked comment is not the latest", async () => {
		expect(
			(await flagged({ comments: [Blocked, "Unblocked: #7 landed."] })).fault,
		).toBe(false);
	});

	it("stays silent on a comment that names Blocked after its opening", async () => {
		expect(
			(await flagged({ comments: ["Not **Blocked** any more."] })).fault,
		).toBe(false);
	});

	const Refused =
		"**Refused attempt 12, 2026-10-26 17:18:** not quiet. `session_count()` = 9 against `--require-quiet=3`.";

	it("warns where the latest comment opens **Refused attempt and nothing gates it, naming what it opens", async () => {
		const { r, fault } = await flagged({ comments: [Blocked, Refused] });
		expect(fault).toBe(true);
		expect(r.out).toContain("#520");
		expect(r.out).toContain("opens **Refused attempt");
	});

	it("stays silent on a **Refused comment that records no attempt", async () => {
		expect(
			(
				await flagged({
					comments: ["**Refused:** the relabel, as out of scope."],
				})
			).fault,
		).toBe(false);
	});

	it("stays silent where a gate line holds a Refused attempt", async () => {
		expect((await flagged({ comments: [Refused], body: Gate })).fault).toBe(
			false,
		);
	});

	it("stays silent where an unexpired Gated until line holds a Refused attempt", async () => {
		expect(
			(
				await flagged({
					comments: [Refused],
					body: "**Gated until:** 2099-01-01 — waiting on a quiet machine\n**Gate basis:** the fleet drains overnight",
				})
			).fault,
		).toBe(false);
	});

	it("stays silent where an open native blocker holds a Refused attempt", async () => {
		expect(
			(
				await flagged({
					comments: [Refused],
					blockers: [{ number: 8, state: "open" }],
				})
			).fault,
		).toBe(false);
	});

	it("reads no comment of an issue that has none", async () => {
		const stub = stubGh([{ number: 521 }]);
		await run([], stub);
		expect(fs.readFileSync(stub.callLog, "utf8")).not.toContain("/comments");
	});

	it.each([
		["the blockers will not read", { comments: [Blocked], blockers: "fail" }],
		[
			"the latest comment will not read",
			{ comments: [Blocked], latestRead: "fail" },
		],
		[
			"the latest comment's page comes back empty",
			{ comments: [Blocked], latestRead: "empty" },
		],
	] as [string, Omit<Issue, "number">][])(
		"warns BLOCKED-UNREADABLE, not PROSE-BLOCKED, where %s",
		async (_, issue) => {
			const { r, fault } = await flagged(issue);
			expect(fault).toBe(false);
			expect(r.out).toContain("BLOCKED-UNREADABLE");
			expect(r.out).toContain("#520");
		},
	);
});

const gitIn = (cwd: string, args: string[]) =>
	execFileSync("git", args, {
		cwd,
		encoding: "utf8",
		env: {
			...process.env,
			GIT_AUTHOR_NAME: "t",
			GIT_AUTHOR_EMAIL: "t@t",
			GIT_COMMITTER_NAME: "t",
			GIT_COMMITTER_EMAIL: "t@t",
		},
	}).trim();

const releaseBuilt = (
	rendered: (source: string) => string,
	plugin = "workflow-core",
) =>
	defineTemplate((root) => {
		fs.mkdirSync(path.join(root, ".claude-plugin"));
		fs.writeFileSync(
			path.join(root, ".claude-plugin", "plugin.json"),
			JSON.stringify({ name: plugin }),
		);
		gitIn(root, ["init", "-q", "-b", "main"]);
		gitIn(root, [
			"commit",
			"-q",
			"--allow-empty",
			"-m",
			"Cite #5684 and build the module (#5683)",
		]);
		const source = gitIn(root, ["rev-parse", "HEAD"]);
		gitIn(root, ["commit", "-q", "--allow-empty", "-m", rendered(source)]);
		gitIn(root, ["tag", "v1.0.0"]);
	});

const coreRelease = (source: string) =>
	`Release workflow-core v1.0.0, rendered from ${source}`;
const released = releaseBuilt(coreRelease);
const unrendered = releaseBuilt(() => "Release workflow-core v1.0.0");
const adopterReleased = releaseBuilt(coreRelease, "adopter");

describe("a shipped ticket gated on an adopter's issue (#5698)", () => {
	const gated = (ref: string) =>
		`**Gated on:** ${ref} closes — abandon if: the adopter drops the module\n**Gate basis:** the adopter ticket consumes the build`;
	const shippedGated = async (issue: Issue) =>
		(await run([], stubGh([issue]))).out;

	it("warns where the ticket's build is in the newest release, naming the tag and the adopter ticket", async () => {
		released.instantiate(dir);
		const out = await shippedGated({
			number: 5683,
			body: gated("lucmoseley/mantahostels#3905"),
		});
		expect(out).toContain("SHIPPED-GATED");
		expect(out).toContain("#5683");
		expect(out).toContain("shipped in v1.0.0");
		expect(out).toContain("lucmoseley/mantahostels#3905");
	});

	it.for([
		{
			what: "a ticket a released subject cites outside its trailing reference",
			number: 5684,
			ref: "m/t#3905",
		},
		{ what: "a gate on its own repo's issue", number: 5683, ref: "#12" },
	])("stays silent on $what", async ({ number, ref }) => {
		released.instantiate(dir);
		expect(await shippedGated({ number, body: gated(ref) })).not.toContain(
			"SHIPPED-GATED",
		);
	});

	it("stays silent in an adopter on the release the core-host case warns on (#5758)", async () => {
		adopterReleased.instantiate(dir);
		const out = await shippedGated({ number: 5683, body: gated("m/t#3905") });
		expect(out).not.toContain("SHIPPED-GATED");
		expect(out).not.toContain("Unread: the newest release");
	});

	it("stays silent where the directory is no clone", async () => {
		expect(
			await shippedGated({ number: 5683, body: gated("m/t#3905") }),
		).not.toContain("SHIPPED-GATED");
	});

	it("says SHIPPED-GATED is unjudged where the newest tag names no source", async () => {
		unrendered.instantiate(dir);
		const out = await shippedGated({ number: 5683, body: gated("m/t#3905") });
		expect(out).not.toContain("its build shipped");
		expect(out).toContain(
			"Unread: the newest release's commits (v1.0.0: its message carries no rendered-from line), so SHIPPED-GATED is unjudged.",
		);
	});
});
