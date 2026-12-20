// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { withHostConfig } from "./lib/config-testkit.ts";
import {
	installGhStubServer,
	type StubGh,
	stubGhScript,
} from "./lib/gh-stub.ts";
import { runInProcess } from "./lib/run-in-process.js";

const SCRIPT = path.resolve(__dirname, "check-clobbered-bodies.js");

const hostRoot = withHostConfig({ tracker: "owner/repo" });

const NOW = "2026-08-01T12:00:00Z";

let dir: string;

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "clobber-"));
});
afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});

const L = (tag: string) =>
	`- [${tag}](https://github.com/owner/repo/issues/1) — the ruling recorded for ${tag}`;

const body = (...ls: string[]) => ls.join("\n");

interface Issue {
	number: number;
	title?: string;
	revisions: { at: string; body: string }[];
	current?: string;
	lastEditedAt?: string;
	updatedAt?: string;
}

const HANDLER = `const fs = require("node:fs");
const [fixtureFile, callsFile] = [env.FIXTURE, env.CALLS];
const fx = JSON.parse(fs.readFileSync(fixtureFile, "utf8"));
const args = argv;
const query = (args.find((a) => a.startsWith("query=")) || "").slice(6);
const vars = Object.fromEntries(
  args.filter((a) => /^(n|cursor)=/.test(a)).map((a) => a.split("=")),
);
fs.appendFileSync(callsFile, JSON.stringify({ query, vars }) + "\\n");
const page = (items, from, size) => ({
  pageInfo: { hasNextPage: from + size < items.length, endCursor: String(from + size) },
  nodes: items.slice(from, from + size),
});
const edits = (n, from) =>
  page(fx.hist[n], from, Number(/userContentEdits\\(first:(\\d+)/.exec(query)[1]));
let data;
if (query.includes("issues(")) {
  const listed = fs.readFileSync(callsFile, "utf8").split("issues(").length - 1;
  if (fx.bump && listed > fx.bump.after)
    fx.nodes.find((i) => i.number === fx.bump.number).updatedAt = fx.bump.updatedAt;
  const nodes = query.includes("UPDATED_AT")
    ? [...fx.nodes].sort((a, b) => (b?.updatedAt ?? "").localeCompare(a?.updatedAt ?? ""))
    : fx.nodes;
  data = { repository: { issues: page(nodes, Number(vars.cursor || 0), fx.listPage) } };
} else if (query.includes("lastEditedAt")) {
  const repository = { nameWithOwner: "owner/repo" };
  const errors = [];
  for (const [, n] of query.matchAll(/i(\\d+): issue/g)) {
    repository["i" + n] = fx.nodes.find((i) => i?.number === Number(n)) || null;
    if (!repository["i" + n])
      errors.push({ type: "NOT_FOUND", path: ["repository", "i" + n], message: "Could not resolve to an Issue with the number of " + n + "." });
  }
  if (errors.length > 0) {
    out(JSON.stringify({ data: { repository }, errors }));
    err("gh: " + errors[0].message + "\\n");
    exit(1);
  }
  data = { repository };
} else if (vars.n) {
  data = { repository: { issue: { userContentEdits: edits(vars.n, Number(vars.cursor || 0)) } } };
} else {
  const repository = { nameWithOwner: "owner/repo" };
  for (const [, n] of query.matchAll(/i(\\d+): issue/g))
    repository["i" + n] = { userContentEdits: edits(n, 0) };
  data = { repository };
}
out(JSON.stringify({ data, ...(fx.errors ? { errors: fx.errors } : {}) }));
`;

const serveGh = installGhStubServer(HANDLER);

const stubGh = (
	issues: Issue[],
	{
		failing = false,
		graphqlError = false,
		errorMessage = "Something went wrong",
		listPage = 100,
		isNodeTorn = false,
		isNodeNull = false,
		bump = undefined as
			| { after: number; number: number; updatedAt: string }
			| undefined,
	} = {},
) => {
	const fixture = path.join(dir, "fixture.json");
	const calls = path.join(dir, "calls.jsonl");
	fs.rmSync(calls, { force: true });
	fs.writeFileSync(
		fixture,
		JSON.stringify({
			listPage,
			bump,
			nodes: [
				...(isNodeTorn ? [{ number: 99, updatedAt: NOW }] : []),
				...(isNodeNull ? [null] : []),
				...issues.map((i) => {
					const lastEditedAt = i.lastEditedAt ?? i.revisions.at(-1)?.at ?? null;
					return {
						number: i.number,
						title: i.title ?? `issue ${i.number}`,
						url: `https://github.com/owner/repo/issues/${i.number}`,
						body: i.current ?? i.revisions.at(-1)?.body ?? "",
						lastEditedAt,
						updatedAt: i.updatedAt ?? lastEditedAt,
						userContentEdits: { totalCount: i.revisions.length },
					};
				}),
			],
			hist: Object.fromEntries(
				issues.map((i) => [
					i.number,
					[...i.revisions]
						.reverse()
						.map((r) => ({ editedAt: r.at, diff: r.body })),
				]),
			),
			...(graphqlError ? { errors: [{ message: errorMessage }] } : {}),
		}),
	);
	const stub = failing ? stubGhScript(dir, "", { failing }) : serveGh(dir);
	return {
		...stub,
		env: { ...stub.env, FIXTURE: fixture, CALLS: calls },
		calls: (): { query: string; vars: Record<string, string> }[] =>
			fs.existsSync(calls)
				? fs
						.readFileSync(calls, "utf8")
						.trim()
						.split("\n")
						.map((l) => JSON.parse(l))
				: [],
	};
};

const run = (
	args: string[],
	stub: StubGh,
	extraEnv: Record<string, string> = {},
) => {
	const r = runInProcess(SCRIPT, args, {
		env: {
			...process.env,
			CLAUDE_PROJECT_DIR: hostRoot(),
			WFC_NOW: NOW,
			...stub?.env,
			...extraEnv,
		},
	});
	return { status: r.status, out: `${r.stdout}${r.stderr}` };
};

const CLOBBER: Issue = {
	number: 8,
	title: "taglines — Positioning & taglines",
	revisions: [
		{ at: "2026-08-01T06:00:00Z", body: body(L("older"), L("settled")) },
		{
			at: "2026-08-01T06:02:39Z",
			body: body(L("older"), L("settled"), L("session-one")),
		},
		{
			at: "2026-08-01T06:03:16Z",
			body: body(L("older"), L("settled"), L("session-two")),
		},
	],
};

const LONG = (tag: string) =>
	`${L(tag)}, with the working and the rejected alternative both set out at length`;

const buildLongClobber = (restored: string): Issue => ({
	number: 8,
	title: "taglines — Positioning & taglines",
	revisions: [
		{
			at: "2026-08-01T06:00:00Z",
			body: body(LONG("older"), LONG("settled")),
		},
		{
			at: "2026-08-01T06:02:39Z",
			body: body(LONG("older"), LONG("settled"), LONG("session-one")),
		},
		{
			at: "2026-08-01T06:03:16Z",
			body: body(LONG("older"), LONG("settled"), LONG("session-two")),
		},
	],
	current: body(LONG("older"), LONG("settled"), LONG("session-two"), restored),
});

describe("a clobber", () => {
	it("is reported, and gates", () => {
		const r = run([], stubGh([CLOBBER]));
		expect(r.status).toBe(1);
		expect(r.out).toContain("CLOBBERED");
		expect(r.out).toContain("#8");
		expect(r.out).toContain("session-one");
	});

	it("names how long after the overwritten edit it landed", () => {
		const r = run([], stubGh([CLOBBER]));
		expect(r.out).toMatch(/0\.6 min after the edit it dropped/);
	});

	it("stops being reported once the text is back in the live body", () => {
		const r = run(
			[],
			stubGh([
				{
					...CLOBBER,
					current: body(
						L("older"),
						L("settled"),
						L("session-two"),
						L("session-one"),
					),
				},
			]),
		);
		expect(r.status).toBe(0);
		expect(r.out).toContain("OK");
	});

	it("stops being reported when the restoration reworded the opening", () => {
		const reworded = LONG("session-one").replace(
			"- [session-one]",
			"- [#1 — session-one]",
		);
		const r = run([], stubGh([buildLongClobber(reworded)]));
		expect(r.status).toBe(0);
		expect(r.out).toContain("OK");
	});

	it("goes quiet when a LONG lost line's second window recurs elsewhere — the accepted false negative", () => {
		const lost = LONG("session-one");
		const elsewhere = `an unrelated note quoting ${lost.slice(60, 120)} at length`;
		const r = run([], stubGh([buildLongClobber(elsewhere)]));
		expect(r.status).toBe(0);
		expect(r.out).toContain("OK");
	});

	it("is still reported when a shorter lost line is merely quoted elsewhere", () => {
		const lost = L("session-one");
		const quoted = `a later note that happens to quote ${lost.slice(60)} in passing`;
		const r = run(
			[],
			stubGh([
				{
					...CLOBBER,
					current: body(L("older"), L("settled"), L("session-two"), quoted),
				},
			]),
		);
		expect(r.status).toBe(1);
		expect(r.out).toContain("CLOBBERED");
	});

	it("is still found when the clobbering write made the body LONGER", () => {
		const grown = {
			...CLOBBER,
			revisions: [
				CLOBBER.revisions[0],
				CLOBBER.revisions[1],
				{
					at: "2026-08-01T06:03:16Z",
					body: body(
						L("older"),
						L("settled"),
						L("session-two"),
						L("session-two-extra"),
						L("session-two-more"),
					),
				},
			],
		};
		const r = run([], stubGh([grown]));
		expect(r.status).toBe(1);
		expect(r.out).toContain("CLOBBERED");
	});
});

describe("legitimate edits are not reported", () => {
	it("a concision pass cutting long-standing text", () => {
		const r = run(
			[],
			stubGh([
				{
					number: 20,
					revisions: [
						{ at: "2026-08-01T06:00:00Z", body: body(L("a"), L("b"), L("c")) },
						{
							at: "2026-08-01T07:00:00Z",
							body: body(L("a"), L("b"), L("c"), L("d")),
						},
						{ at: "2026-08-01T08:00:00Z", body: body(L("a"), L("d")) },
					],
				},
			]),
		);
		expect(r.status).toBe(0);
		expect(r.out).not.toContain("CLOBBERED");
	});

	it("an entry edited in place rather than lost", () => {
		const base = `${L("entry")} — recorded`;
		const r = run(
			[],
			stubGh([
				{
					number: 21,
					revisions: [
						{ at: "2026-08-01T06:00:00Z", body: body(L("a")) },
						{ at: "2026-08-01T06:01:00Z", body: body(L("a"), base) },
						{
							at: "2026-08-01T06:02:00Z",
							body: body(L("a"), `${base}, and then extended with more detail`),
						},
					],
				},
			]),
		);
		expect(r.status).toBe(0);
		expect(r.out).not.toContain("CLOBBERED");
	});

	it("a checkbox ticked", () => {
		const crit =
			"- [ ] the acceptance criterion nobody has verified yet, at length";
		const r = run(
			[],
			stubGh([
				{
					number: 22,
					revisions: [
						{ at: "2026-08-01T06:00:00Z", body: body(L("a")) },
						{ at: "2026-08-01T06:01:00Z", body: body(L("a"), crit) },
						{
							at: "2026-08-01T06:02:00Z",
							body: body(L("a"), crit.replace("- [ ]", "- [x]")),
						},
					],
				},
			]),
		);
		expect(r.status).toBe(0);
		expect(r.out).not.toContain("CLOBBERED");
	});

	it("a partial overlap a day later — a rewrite, not a race", () => {
		const r = run(
			[],
			stubGh([
				{
					number: 23,
					revisions: [
						{ at: "2026-08-01T06:00:00Z", body: body(L("a"), L("b")) },
						{
							at: "2026-08-01T06:01:00Z",
							body: body(L("a"), L("b"), L("new1"), L("new2")),
						},
						{
							at: "2026-08-02T06:01:00Z",
							body: body(L("a"), L("b"), L("new2"), L("later")),
						},
					],
				},
			]),
		);
		expect(r.status).toBe(0);
		expect(r.out).not.toContain("SUSPECT");
	});
});

describe("ambiguous transitions", () => {
	it("a partial overlap minutes later is SUSPECT, and does not gate", () => {
		const r = run(
			[],
			stubGh([
				{
					number: 24,
					revisions: [
						{ at: "2026-08-01T06:00:00Z", body: body(L("a"), L("b")) },
						{
							at: "2026-08-01T06:01:00Z",
							body: body(L("a"), L("b"), L("new1"), L("new2")),
						},
						{
							at: "2026-08-01T06:06:00Z",
							body: body(L("a"), L("b"), L("new2"), L("later")),
						},
					],
				},
			]),
		);
		expect(r.status).toBe(0);
		expect(r.out).toContain("SUSPECT");
	});

	it("a removal whose only addition is a heading is not called a clobber", () => {
		const r = run(
			[],
			stubGh([
				{
					number: 27,
					revisions: [
						{ at: "2026-08-01T06:00:00Z", body: body(L("a")) },
						{ at: "2026-08-01T06:01:00Z", body: body(L("a"), L("annotation")) },
						{ at: "2026-08-01T06:02:24Z", body: body(L("a"), "## Notes") },
					],
				},
			]),
		);
		expect(r.out).not.toContain("CLOBBERED");
	});

	it("a removal that adds nothing is not called a clobber", () => {
		const r = run(
			[],
			stubGh([
				{
					number: 25,
					revisions: [
						{ at: "2026-08-01T06:00:00Z", body: body(L("a")) },
						{ at: "2026-08-01T06:01:00Z", body: body(L("a"), L("annotation")) },
						{ at: "2026-08-01T06:02:24Z", body: body(L("a")) },
					],
				},
			]),
		);
		expect(r.status).toBe(0);
		expect(r.out).not.toContain("CLOBBERED");
	});
});

const OLD_CLOBBER: Issue = {
	...CLOBBER,
	lastEditedAt: "2026-01-01T00:00:00Z",
	revisions: CLOBBER.revisions.map((r) => ({
		...r,
		at: r.at.replace("2026-08", "2026-01"),
	})),
};

describe("scope", () => {
	it("skips issues outside the --since window, and --all reaches them", () => {
		expect(run([], stubGh([OLD_CLOBBER])).status).toBe(0);
		const all = run(["--all"], stubGh([OLD_CLOBBER]));
		expect(all.status).toBe(1);
		expect(all.out).toContain("CLOBBERED");
	});

	it("prints the window it read as UTC instants (#7554)", () => {
		const r = run(["--since", "2d"], stubGh([OLD_CLOBBER]));
		expect(r.status).toBe(0);
		expect(r.out).toContain(
			"edited from 2026-07-30T12:00:00.000Z to 2026-08-01T12:00:00.000Z, half-open.",
		);
		const json = runInProcess(SCRIPT, ["--json", "--since", "2d"], {
			env: {
				...process.env,
				CLAUDE_PROJECT_DIR: hostRoot(),
				WFC_NOW: NOW,
				...stubGh([OLD_CLOBBER]).env,
			},
		});
		expect(JSON.parse(json.stdout)).toMatchObject({
			window: "2026-07-30T12:00:00.000Z",
			until: "2026-08-01T12:00:00.000Z",
		});
	});

	it("closes the --since window as the injected clock, not real time, moves past it", () => {
		const farFuture = run([], stubGh([CLOBBER]), {
			WFC_NOW: "2027-01-01T00:00:00Z",
		});
		expect(farFuture.status).toBe(0);
		expect(farFuture.out).toContain("OK");
		expect(farFuture.out).not.toContain("CLOBBERED");
	});

	it("keeps the --since window open on an injected clock anchored before the fixture", () => {
		const past = run([], stubGh([CLOBBER]), {
			WFC_NOW: "2025-06-01T00:00:00Z",
		});
		expect(past.status).toBe(1);
		expect(past.out).toContain("CLOBBERED");
	});

	it("--all ignores a malformed WFC_NOW, which its unread cutoff never touches", () => {
		const r = run(["--all"], stubGh([CLOBBER]), { WFC_NOW: "not-a-date" });
		expect(r.status).toBe(1);
		expect(r.out).toContain("CLOBBERED");
	});

	it("refuses --since and --all together rather than ignoring one", () => {
		const r = run(["--all", "--since", "7d"], stubGh([CLOBBER]));
		expect(r.status).toBe(2);
		expect(r.out).toContain("contradict");
	});

	it("ignores an issue with fewer than two recorded edits", () => {
		const r = run(
			[],
			stubGh([
				{
					number: 26,
					revisions: [{ at: "2026-08-01T06:00:00Z", body: body(L("a")) }],
				},
			]),
		);
		expect(r.status).toBe(0);
		expect(r.out).toContain("0 body transition");
	});
});

describe("--rescan", () => {
	it("reports a finding on an issue last edited before the window when it is named", () => {
		const r = run(["--since", "2d", "--rescan", "8"], stubGh([OLD_CLOBBER]));
		expect(r.status).toBe(1);
		expect(r.out).toContain("CLOBBERED");
		expect(r.out).toContain("or among the 1 named to re-scan");
	});

	it("fetches by number a named issue the windowed listing stopped short of", () => {
		const stub = stubGh(
			[
				{ ...CLOBBER, number: 1 },
				{ ...OLD_CLOBBER, number: 2, lastEditedAt: "2026-02-01T00:00:00Z" },
				OLD_CLOBBER,
			],
			{ listPage: 1 },
		);
		const r = run(["--since", "2d", "--rescan", "8"], stub);
		expect(
			stub
				.calls()
				.filter((c) => /i8: issue\(number: 8\) \{ number/.test(c.query)),
		).toHaveLength(1);
		expect(r.out).toContain("#8 taglines");
		expect(r.out).not.toContain("#2 ");
	});

	it("goes quiet on a named issue whose lost text is back in the live body", () => {
		const restored = {
			...OLD_CLOBBER,
			current: body(
				L("older"),
				L("settled"),
				L("session-two"),
				L("session-one"),
			),
		};
		const r = run(["--since", "2d", "--rescan", "8"], stubGh([restored]));
		expect(r.status).toBe(0);
		expect(r.out).not.toContain("CLOBBERED");
	});

	it("names and drops an issue that no longer resolves, scanning the rest", () => {
		const r = run(["--since", "2d", "--rescan", "8,99"], stubGh([CLOBBER]));
		expect(r.status).toBe(1);
		expect(r.out).toContain("#99 no longer resolves");
		expect(r.out).toContain("CLOBBERED");
	});

	it("refuses --rescan with --all as a bad invocation, naming the contradiction", () => {
		const r = run(["--all", "--rescan", "8"], stubGh([CLOBBER]));
		expect(r.status).toBe(2);
		expect(r.out).toContain("contradict");
	});

	it("refuses a --rescan value that is not issue numbers as a bad invocation, naming it", () => {
		const r = run(["--rescan", "8,x"], stubGh([CLOBBER]));
		expect(r.status).toBe(2);
		expect(r.out).toContain(
			"--rescan needs issue numbers, comma-separated, got 8,x",
		);
	});
});

const cleanIssues = (count: number, from: number, day: string): Issue[] =>
	Array.from({ length: count }, (_, k) => {
		const at = `${day}T06:${String(k).padStart(2, "0")}:00Z`;
		return {
			number: from + k,
			revisions: [
				{ at, body: body(L(`q${k}`)) },
				{ at, body: body(L(`q${k}`), L(`r${k}`)) },
			],
		};
	});

const listCalls = (stub: ReturnType<typeof stubGh>) =>
	stub.calls().filter((c) => c.query.includes("issues("));
const batchCalls = (stub: ReturnType<typeof stubGh>) =>
	stub.calls().filter((c) => /i\d+: issue/.test(c.query));

describe("fetching (#1628)", () => {
	it("reads an issue whose history runs past one page in full", () => {
		const filler = Array.from({ length: 42 }, (_, k) => ({
			at: `2026-08-01T07:${String(k).padStart(2, "0")}:00Z`,
			body: body(L("older"), L("settled"), L("session-two"), `filler ${k}`),
		}));
		const stub = stubGh([
			{ ...CLOBBER, revisions: [...CLOBBER.revisions, ...filler] },
		]);
		const r = run([], stub);
		expect(r.status).toBe(1);
		expect(r.out).toContain("session-one");
		expect(stub.calls().filter((c) => c.vars.n === "8")).toHaveLength(2);
	});

	it("stops a windowed listing at the first page reaching past the cutoff, and --all reads every page", () => {
		const issues = [
			...cleanIssues(3, 100, "2026-07-30"),
			...cleanIssues(7, 200, "2026-01-01"),
		];
		const windowed = stubGh(issues, { listPage: 2 });
		const w = run(["--since", "7d"], windowed);
		expect(w.status).toBe(0);
		expect(w.out).toContain("across 3 issue(s)");
		expect(listCalls(windowed)).toHaveLength(3);
		expect(listCalls(windowed)[0]?.query).toContain("UPDATED_AT");

		const all = stubGh(issues, { listPage: 2 });
		const a = run(["--all"], all);
		expect(a.status).toBe(0);
		expect(a.out).toContain("across 10 issue(s)");
		expect(listCalls(all)).toHaveLength(5);
		expect(listCalls(all)[0]?.query).not.toContain("UPDATED_AT");
	});

	it("still finds an issue whose update mid-listing moved it onto a page already read", () => {
		const moved = {
			...CLOBBER,
			revisions: CLOBBER.revisions.map((revision) => ({
				...revision,
				at: revision.at.replace("2026-08-01", "2026-07-20"),
			})),
		};
		const stub = stubGh(
			[
				moved,
				...cleanIssues(3, 100, "2026-07-30"),
				...cleanIssues(2, 200, "2026-01-01"),
			],
			{
				listPage: 2,
				bump: { after: 1, number: 8, updatedAt: "2026-08-01T11:00:00Z" },
			},
		);
		const r = run([], stub);
		expect(r.status).toBe(1);
		expect(r.out).toContain("session-one");
		expect(r.out).toContain("across 4 issue(s)");
	});

	it("fetches 25 histories a call", () => {
		const stub = stubGh(cleanIssues(30, 100, "2026-08-01"));
		const r = run([], stub);
		expect(r.status).toBe(0);
		expect(r.out).toContain("across 30 issue(s)");
		expect(
			batchCalls(stub).map((c) => c.query.match(/: issue/g)?.length),
		).toEqual([25, 5]);
	});

	it("splits a call whose estimated response passes 4 MB", () => {
		const overHalfABatch = "x".repeat(110_000);
		const stub = stubGh(
			cleanIssues(3, 100, "2026-08-01").map(({ revisions, ...i }) => ({
				...i,
				revisions: Array.from({ length: 20 }, () => revisions[0]),
				current: overHalfABatch,
			})),
		);
		const r = run([], stub);
		expect(r.status).toBe(0);
		expect(r.out).toContain("across 3 issue(s)");
		expect(batchCalls(stub)).toHaveLength(3);
	});

	it("keeps every finding's key across batch boundaries, windowed and --all", () => {
		const buildSuspect = (n: number): Issue => ({
			number: n,
			revisions: [
				{ at: "2026-08-01T06:00:00Z", body: body(L("a"), L("b")) },
				{
					at: "2026-08-01T06:01:00Z",
					body: body(L("a"), L("b"), L("new1"), L("new2")),
				},
				{
					at: "2026-08-01T06:06:00Z",
					body: body(L("a"), L("b"), L("new2"), L("later")),
				},
			],
		});
		const issues = [
			{ ...CLOBBER, number: 3 },
			buildSuspect(4),
			...cleanIssues(26, 100, "2026-08-01"),
			{ ...CLOBBER, number: 300 },
			buildSuspect(301),
		];
		const expected = [
			"CLOBBERED\t#3\t2026-08-01T06:03:16Z",
			"CLOBBERED\t#300\t2026-08-01T06:03:16Z",
			"SUSPECT\t#301\t2026-08-01T06:06:00Z",
			"SUSPECT\t#4\t2026-08-01T06:06:00Z",
		];
		for (const args of [[], ["--all"]]) {
			const r = run([...args, "--json"], stubGh(issues));
			expect(r.status).toBe(1);
			const keys = JSON.parse(r.out.slice(0, r.out.lastIndexOf("}") + 1))
				.findings.map((f: { key: string }) => f.key)
				.sort();
			expect(keys).toEqual(expected);
		}
	});
});

describe("reviewed findings", () => {
	const reviewedFile = () =>
		path.join(hostRoot(), "docs", "clobber-reviewed.json");
	const review = (entries: Record<string, string> | string) => {
		fs.mkdirSync(path.dirname(reviewedFile()), { recursive: true });
		fs.writeFileSync(
			reviewedFile(),
			typeof entries === "string" ? entries : JSON.stringify(entries),
		);
	};
	afterEach(() => fs.rmSync(reviewedFile(), { force: true }));

	const editAt = "2026-08-01T06:06:00Z";
	const buildSuspect = (n: number, at = editAt): Issue => ({
		number: n,
		revisions: [
			{ at: "2026-08-01T06:00:00Z", body: body(L("a"), L("b")) },
			{
				at: "2026-08-01T06:01:00Z",
				body: body(L("a"), L("b"), L("new1"), L("new2")),
			},
			{ at, body: body(L("a"), L("b"), L("new2"), L("later")) },
		],
	});
	const buildPassed = (n: number): Issue => ({
		...buildSuspect(n),
		lastEditedAt: "2026-07-01T00:00:00Z",
	});
	const keys = (args: string[], issues: Issue[]) => {
		const r = run([...args, "--json"], stubGh(issues));
		return JSON.parse(r.out.slice(0, r.out.lastIndexOf("}") + 1))
			.findings.map((f: { key: string }) => f.key)
			.sort();
	};

	it("reports a SUSPECT whose identity the host reviewed as SUSPECT-REVIEWED, naming the reason", () => {
		review({ [`#24\t${editAt}`]: "a deliberate rewrite, read 2 Aug" });
		expect(keys([], [buildSuspect(24)])).toEqual([
			`SUSPECT-REVIEWED\t#24\t${editAt}`,
		]);
		const r = run([], stubGh([buildSuspect(24)]));
		expect(r.out).toContain("a deliberate rewrite, read 2 Aug");
		expect(r.status).toBe(0);
	});

	it("still reports a SUSPECT on the same issue at another edit time, and calls the entry stale", () => {
		review({ "#24\t2026-07-01T00:00:00Z": "an earlier edit" });
		expect(keys([], [buildSuspect(24)])).toEqual([
			"REVIEWED-STALE\t#24\t2026-07-01T00:00:00Z",
			`SUSPECT\t#24\t${editAt}`,
		]);
	});

	it("never judges an entry stale whose issue the run did not scan", () => {
		review({
			[`#24\t${editAt}`]: "outside the window",
			[`#99\t${editAt}`]: "absent",
		});
		expect(keys(["--since", "1d"], [buildPassed(24)])).toEqual([]);
	});

	it("keeps matching a reviewed issue the window has passed once --rescan names it", () => {
		review({ [`#24\t${editAt}`]: "a deliberate rewrite" });
		expect(
			keys(["--since", "1d", "--rescan", "24"], [buildPassed(24)]),
		).toEqual([`SUSPECT-REVIEWED\t#24\t${editAt}`]);
	});

	const clobberAt = "2026-08-01T06:03:16Z";
	it("reports a CLOBBERED whose identity the host reviewed as CLOBBERED-REVIEWED, naming the reason, and exits clean", () => {
		review({ [`#8\t${clobberAt}`]: "rewrote the plan in plain words" });
		const json = run(["--json"], stubGh([CLOBBER])).out;
		const data = JSON.parse(json.slice(0, json.lastIndexOf("}") + 1));
		expect(data.findings.map((f: { key: string }) => f.key)).toEqual([
			`CLOBBERED-REVIEWED\t#8\t${clobberAt}`,
		]);
		expect(data.clobbered).toEqual([]);
		expect(data.clobberedReviewed.map((i: { at: string }) => i.at)).toEqual([
			clobberAt,
		]);
		const r = run([], stubGh([CLOBBER]));
		expect(r.out).toContain("CLOBBERED-REVIEWED (1)");
		expect(r.out).toContain("rewrote the plan in plain words");
		expect(r.out).not.toContain("CLOBBERED (1)");
		expect(r.status).toBe(0);
	});

	it("still FAILs a CLOBBERED on the same issue at another edit time, and calls the entry stale", () => {
		review({ "#8\t2026-07-01T00:00:00Z": "an earlier edit" });
		expect(keys([], [CLOBBER])).toEqual([
			`CLOBBERED\t#8\t${clobberAt}`,
			"REVIEWED-STALE\t#8\t2026-07-01T00:00:00Z",
		]);
		expect(run([], stubGh([CLOBBER])).status).toBe(1);
	});

	it("matches entries against both kinds in one run, staling only the entry that matches neither", () => {
		review({
			[`#8\t${clobberAt}`]: "a deliberate rewrite",
			[`#24\t${editAt}`]: "another deliberate rewrite",
			"#24\t2026-07-01T00:00:00Z": "matches nothing",
		});
		expect(keys([], [CLOBBER, buildSuspect(24)])).toEqual([
			`CLOBBERED-REVIEWED\t#8\t${clobberAt}`,
			"REVIEWED-STALE\t#24\t2026-07-01T00:00:00Z",
			`SUSPECT-REVIEWED\t#24\t${editAt}`,
		]);
	});

	it("accepts nothing where the host keeps no file", () => {
		expect(keys([], [buildSuspect(24)])).toEqual([`SUSPECT\t#24\t${editAt}`]);
	});

	it.each([
		["will not parse", "{ not json", "unparseable"],
		["is an array", "[]", "not an object"],
		["keys by issue alone", JSON.stringify({ "#24": "r" }), "is no"],
		[
			"gives no reason",
			JSON.stringify({ [`#24\t${editAt}`]: "" }),
			"needs a reason",
		],
	])("is BROKEN on a file that %s", (_, text, why) => {
		review(text);
		const r = run([], stubGh([buildSuspect(24)]));
		expect(r.out).toContain("docs/clobber-reviewed.json");
		expect(r.out).toContain(why);
		expect(r.status).toBe(2);
	});
});

describe("it cannot run", () => {
	it("SKIPs when GitHub is unreachable", () => {
		const r = run([], stubGh([CLOBBER], { failing: true }));
		expect(r.status).toBe(0);
		expect(r.out).toContain("SKIP");
	});

	it("is BROKEN when GraphQL returns errors beside its data", () => {
		const r = run([], stubGh([CLOBBER], { graphqlError: true }));
		expect(r.status).toBe(2);
		expect(r.out).toContain("BROKEN");
	});

	it("is BROKEN on a null row in the issue list (#6093), against is BROKEN on a listed issue with no title or url, never scanning one issue fewer (#6132), against is reported, and gates", () => {
		const r = run([], stubGh([CLOBBER], { isNodeNull: true }));
		expect(r.status).toBe(2);
		expect(r.out).toContain(
			"BROKEN: GitHub answered, but the answer was malformed (issues: row 1 is not an object)",
		);
	});

	it("is BROKEN on a listed issue with no title or url, never scanning one issue fewer (#6132), against is reported, and gates", () => {
		const r = run([], stubGh([CLOBBER], { isNodeTorn: true }));
		expect(r.status).toBe(2);
		expect(r.out).toContain(
			"BROKEN: GitHub answered, but the answer was malformed (issues: row 0: field title is not a string)",
		);
		expect(r.out).not.toContain("the gh call failed");
	});

	it("SKIPs a rate-limited sweep rather than calling itself broken", () => {
		const r = run(
			["--all"],
			stubGh([CLOBBER], {
				graphqlError: true,
				errorMessage: "API rate limit exceeded for user ID 1.",
			}),
		);
		expect(r.status).toBe(0);
		expect(r.out).toContain("SKIP");
	});

	it("is BROKEN on a --since outside the shared grammar", () => {
		const r = run(["--since", "soon"], stubGh([CLOBBER]));
		expect(r.status).toBe(2);
		expect(r.out).toContain("BROKEN");
	});

	it("is BROKEN on a bare-number --since, naming the <N>d it probably meant", () => {
		const r = run(["--since", "7"], stubGh([CLOBBER]));
		expect(r.status).toBe(2);
		expect(r.out).toContain("(did you mean 7d?)");
	});

	it("is BROKEN on a WFC_NOW that is not a date", () => {
		const r = run([], stubGh([CLOBBER]), { WFC_NOW: "not-a-date" });
		expect(r.status).toBe(2);
		expect(r.out).toContain("BROKEN");
		expect(r.out).toContain("WFC_NOW is not a date");
	});

	it("caps a finding to WARN under --warn", () => {
		const r = run(["--warn"], stubGh([CLOBBER]));
		expect(r.status).toBe(0);
		expect(r.out).toContain("WARN");
	});
});
