// @vitest-environment node

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { blockedByMany } from "./blocked-by-batch.js";
import { GH_LOGGED_OUT, GH_NOT_FOUND } from "./gh-fake.ts";
import {
	buildPage,
	buildPrintedAnswer,
	installGhRoutesGraphql,
	stubGhRoutes,
} from "./gh-stub.ts";

const routesGraphql = installGhRoutesGraphql();

let dir: string;
const log = () => path.join(dir, "calls.log");
const calls = () => fs.readFileSync(log(), "utf8").trim().split("\n");

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "gh-routes-test-"));
});
afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});

const call = (gh: string, ...args: string[]) =>
	spawnSync(gh, args, { encoding: "utf8" });

it("routes an api call on its path and fields as a query string, the first matching key winning", () => {
	const { gh } = stubGhRoutes(
		dir,
		{
			"*/issues?state=closed*": GH_NOT_FOUND,
			"*/issues?*": buildPage("issuesPage", [{ number: 4 }]),
			"*/issues": buildPage("issuesPage", [{ number: 5 }]),
		},
		{ log: log() },
	);
	const closed = call(gh, "api", "x/issues", "-X", "GET", "-f", "state=closed");
	expect(closed.status).toBe(GH_NOT_FOUND.status);
	expect(closed.stderr).toBe(GH_NOT_FOUND.stderr);
	const open = call(
		gh,
		"api",
		"x/issues",
		"-X",
		"GET",
		"-f",
		"state=open",
		"--slurp",
	);
	expect(JSON.parse(open.stdout)).toEqual([[{ number: 4 }]]);
	expect(JSON.parse(call(gh, "api", "x/issues", "--slurp").stdout)).toEqual([
		[{ number: 5 }],
	]);
	expect(calls()).toEqual([
		"api x/issues -X GET -f state=closed",
		"api x/issues -X GET -f state=open --slurp",
		"api x/issues --slurp",
	]);
});

it("keys a field call sent without -X GET as the POST gh makes of it", () => {
	const { gh } = stubGhRoutes(dir, {
		"x/issues?*": buildPage("issuesPage", []),
		"POST x/issues?title=t": buildPrintedAnswer("{}"),
	});
	expect(call(gh, "api", "x/issues", "-f", "title=t").stdout).toBe("{}");
});

it("routes any other call on its whole argv, and wraps a slurped object", () => {
	const { gh } = stubGhRoutes(dir, {
		"issue view 7 *": {
			kind: "issue",
			value: { number: 7, state: "open" },
			slurp: true,
		},
	});
	const r = call(gh, "issue", "view", "7", "--json", "state");
	expect(JSON.parse(r.stdout)).toEqual([{ number: 7, state: "open" }]);
});

it("resolves {owner}/{repo} to the repo of the checkout gh runs in, leaving it literal elsewhere", () => {
	const a = path.join(dir, "a");
	fs.mkdirSync(path.join(a, "sub"), { recursive: true });
	fs.mkdirSync(path.join(dir, "ab"));
	const { gh } = stubGhRoutes(
		dir,
		{
			"repos/o/a/issues?state=open": buildPrintedAnswer("a"),
			"repos/{owner}/{repo}/issues?state=open":
				buildPrintedAnswer("unresolved"),
		},
		{ checkoutRepos: { [a]: "o/a" } },
	);
	const answerIn = (cwd: string) =>
		spawnSync(
			gh,
			["api", "repos/{owner}/{repo}/issues", "-X", "GET", "-f", "state=open"],
			{ cwd, encoding: "utf8" },
		).stdout;
	expect(answerIn(path.join(a, "sub"))).toBe("a");
	expect(answerIn(path.join(dir, "ab"))).toBe("unresolved");
});

it("routes a call on its own command when its --body quotes another call's", () => {
	const { gh } = stubGhRoutes(dir, {
		"issue view 2 *": buildPrintedAnswer("view"),
		"issue create *": buildPrintedAnswer("create"),
	});
	const r = call(
		gh,
		"issue",
		"create",
		"--body",
		"failed: issue view 2 --json body",
	);
	expect(r.stdout).toBe("create");
});

it("fails a call no key matches, naming it", () => {
	const { gh } = stubGhRoutes(dir, { "x/issues": GH_LOGGED_OUT });
	const r = call(gh, "api", "x/pulls");
	expect(r.status).toBe(1);
	expect(r.stderr).toBe("gh route stub: no route for: api x/pulls\n");
});

it("refuses graphql ahead of a catch-all route where no graphql server was passed, naming the installer", () => {
	const { gh } = stubGhRoutes(dir, { "*": buildPrintedAnswer("caught") });
	const r = call(gh, "api", "graphql", "-f", "query=x");
	expect(r.status).toBe(1);
	expect(r.stdout).toBe("");
	expect(r.stderr).toBe(
		"gh route stub: graphql needs the graphql option, from installGhRoutesGraphql\n",
	);
});

it("refuses a body holding a key gh's recorded answer lacks", () => {
	expect(() =>
		stubGhRoutes(dir, { "*": buildPage("blockedByPage", [{ nope: 1 }]) }),
	).toThrow("gh never sends blockedByPage[][].nope");
});

it("answers the batched blockers read from each issue's exact blocked_by route, null sending the rest to REST", async () => {
	const at = (n: number) =>
		`repos/{owner}/{repo}/issues/${n}/dependencies/blocked_by`;
	vi.stubEnv(
		"WFC_GH",
		stubGhRoutes(
			dir,
			{
				[at(5)]: buildPage("blockedByPage", [{ number: 9, state: "open" }]),
				[at(6)]: GH_NOT_FOUND,
				"*": GH_NOT_FOUND,
			},
			{ log: log(), graphql: routesGraphql() },
		).gh,
	);
	const reads = await blockedByMany(
		[{ number: 5 }, { number: 6 }, { number: 7 }],
		{ repo: "{owner}/{repo}", home: null },
	);
	expect(reads.map((r) => r.read.ok)).toEqual([true, false, false]);
	const first = reads[0]?.read;
	if (!first?.ok) throw new Error("the first read failed");
	expect(first.edges.map((e) => e.number)).toEqual([9]);
	const rest = calls().filter((c) => !c.startsWith("api graphql"));
	expect(rest.some((c) => c.includes("/issues/5/"))).toBe(false);
	expect(rest.some((c) => c.includes("/issues/6/"))).toBe(true);
	expect(rest.some((c) => c.includes("/issues/7/"))).toBe(true);
});

it("serves a graphql key in place of the derived blockers read", () => {
	const { gh } = stubGhRoutes(dir, { graphql: GH_LOGGED_OUT });
	const r = call(gh, "api", "graphql", "-f", "query=q");
	expect(r.status).toBe(GH_LOGGED_OUT.status);
	expect(r.stderr).toBe(GH_LOGGED_OUT.stderr);
});
