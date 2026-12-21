// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { GH_NOT_FOUND } from "./lib/gh-fake.ts";
import {
	buildPage,
	HERE,
	type RouteAnswer,
	stubGhRoutes,
	THERE,
} from "./lib/gh-stub.ts";
import {
	buildRow,
	dir,
	type Issue,
	NO_EDGES,
	run,
	stubGh,
} from "./lib/issue-labels-testkit.ts";

const MAP: Issue = { number: 96, labels: ["wayfinder:map"] };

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
		const rows = issues.map(buildRow);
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
