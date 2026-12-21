// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
	daysAgo,
	installPickNextHarness,
	run,
	stubBrokenRepo,
	stubRepo,
} from "./lib/pick-next-testkit.ts";

installPickNextHarness();

describe("possible file collisions", () => {
	const table = (out: string) => out.split(/^-+$/m)[1].split("\n\n")[0];

	it("reports two shortlisted issues whose bodies name the same tracked file", async () => {
		stubRepo(["scripts/lib/guard-log.sh", "scripts/pick-next.js"]);
		const r = await run({
			issues: [
				{ number: 181, body: "rework `scripts/lib/guard-log.sh`" },
				{ number: 183, body: "the parser in `scripts/lib/guard-log.sh`" },
				{ number: 184, body: "nothing shared here: `scripts/pick-next.js`" },
			],
		});
		expect(r.out).toMatch(
			/possible collision: #181 <-> #183 on scripts\/lib\/guard-log\.sh/,
		);
		expect(r.out.match(/possible collision:/g)).toHaveLength(1);
	});

	it("pairs the whole frontier, not just the rows --limit prints", async () => {
		stubRepo(["scripts/a.js"]);
		const r = await run(
			{
				issues: [
					{ number: 1 },
					{ number: 2, body: "`scripts/a.js`" },
					{ number: 3, body: "`scripts/a.js`" },
				],
			},
			["--limit", "1"],
		);
		expect(r.order()).toEqual([1]);
		expect(r.out).toMatch(/possible collision: #2 <-> #3 on scripts\/a\.js/);
	});

	it("leaves the shortlist byte-identical — it annotates, it never sorts", async () => {
		stubRepo(["scripts/a.js", "scripts/b.js"]);
		const issues = [{ number: 4 }, { number: 7 }, { number: 9 }];
		const bare = await run({ issues });
		const bodies: Record<number, string> = {
			4: "`scripts/a.js`",
			7: "`scripts/a.js` and `scripts/b.js`",
			9: "`scripts/a.js`",
		};
		const annotated = await run({
			issues: issues.map((i) => ({ ...i, body: bodies[i.number] })),
		});
		expect(table(annotated.out)).toBe(table(bare.out));
		expect(annotated.order()).toEqual([4, 7, 9]);
		expect(annotated.out).toMatch(/possible collision: #4 <-> #7/);
		expect(annotated.out).toMatch(/possible collision: #4 <-> #9/);
		expect(annotated.out).toMatch(/possible collision: #7 <-> #9/);
	});

	it("says so, and still prints a shortlist, when the tracked files are unreadable", async () => {
		stubBrokenRepo();
		const r = await run({
			issues: [
				{ number: 1, body: "`scripts/a.js`" },
				{ number: 2, body: "`scripts/a.js`" },
			],
		});
		expect(r.status).toBe(0);
		expect(r.order()).toEqual([1, 2]);
		expect(r.out).toMatch(/POSSIBLE FILE COLLISIONS — unavailable/);
		expect(r.out).not.toMatch(/possible collision:/);
	});

	it("carries the pairs and each issue's paths into JSON", async () => {
		stubRepo(["scripts/a.js", "scripts/b.js"]);
		const r = await run(
			{
				issues: [
					{ number: 1, body: "`scripts/a.js` and `scripts/b.js`" },
					{ number: 2, body: "`scripts/a.js`" },
				],
			},
			["--json"],
		);
		const j = r.json();
		expect(j.possibleCollisions).toEqual([
			{ a: 1, b: 2, paths: ["scripts/a.js"] },
		]);
		expect(j.frontier[0].pathsNamed).toEqual(["scripts/a.js", "scripts/b.js"]);
		expect(j.pathsUnavailable).toBe(null);
	});

	it("points the summary at the DOC-MAP QUEUE only when that block prints", async () => {
		stubRepo(["docs/doc-map.md"]);
		const r = await run({
			issues: [
				{ number: 1, body: "stamp `docs/doc-map.md` and §B2" },
				{ number: 2, body: "also `docs/doc-map.md`" },
			],
		});
		expect(r.out).toMatch(
			/1 pair sharing only a stamp path \(docs\/doc-map\.md\) suppressed — see the DOC-MAP QUEUE below;/,
		);
		expect(r.out).toMatch(/DOC-MAP QUEUE \(1\)/);
	});

	it("prints the band-read nominations, and nominates nobody off a stamp-only overlap (mantahostels#1484)", async () => {
		stubRepo(["scripts/a.js", "docs/doc-map.md"]);
		const r = await run({
			issues: [
				{ number: 1, body: "writes `scripts/a.js`" },
				{ number: 2, body: "also `scripts/a.js`" },
				{ number: 3, body: "stamp `docs/doc-map.md`" },
				{ number: 4, body: "also `docs/doc-map.md`" },
			],
		});
		expect(r.out).toMatch(/BAND-READ NOMINATIONS \(2\)/);
		expect(r.out).toMatch(/#1 on scripts\/a\.js — with #2/);
		expect(r.out).toMatch(/#2 on scripts\/a\.js — with #1/);
		expect(r.out).not.toMatch(/#3 on /);
		expect(r.out).not.toMatch(/#4 on /);
	});

	it("keeps a suppressed pair in --json", async () => {
		stubRepo(["docs/doc-map.md"]);
		const r = await run(
			{
				issues: [
					{ number: 1, body: "`docs/doc-map.md`" },
					{ number: 2, body: "`docs/doc-map.md`" },
				],
			},
			["--json"],
		);
		expect(r.json().possibleCollisions).toEqual([
			{ a: 1, b: 2, paths: ["docs/doc-map.md"] },
		]);
	});

	it("adds no API call — the bodies come from the list call already made", async () => {
		stubRepo(["scripts/a.js"]);
		const withBodies = await run({
			issues: [
				{ number: 1, body: "`scripts/a.js`" },
				{ number: 2, body: "`scripts/a.js`" },
			],
		});
		expect(
			withBodies.calls().filter((c) => /issues\?state=open/.test(c)),
		).toHaveLength(1);
		expect(withBodies.calls().join("\n")).not.toMatch(/\/(files|contents)/);
	});
});

describe("the doc-map queue", () => {
	const parseQueueLine = (out: string) =>
		out.match(/just the top:\n {2}(.*)/)?.[1] ?? null;

	it("flags the bodies naming a §B entry as one queue, in shortlist order", async () => {
		const r = await run({
			issues: [
				{ number: 1, body: "no entry here" },
				{ number: 2, body: "extends §B2 with the measurement" },
				{ number: 3, body: "writes §B7" },
			],
		});
		expect(r.out).toMatch(/DOC-MAP QUEUE/);
		expect(parseQueueLine(r.out)).toBe("#2, #3");
	});

	it("prints the whole queue as one line, excluding none of it", async () => {
		const r = await run({
			issues: [
				{ number: 1, body: "§B1" },
				{ number: 2, body: "§B2" },
			],
		});
		expect(parseQueueLine(r.out)).toBe("#1, #2");
		expect(r.order()).toEqual([1, 2]);
		expect(r.out).not.toMatch(/EXCLUDED\n\n#/);
	});

	it("does not reorder the shortlist a flagged body sits in", async () => {
		const r = await run({
			issues: [
				{ number: 1, body: "nothing" },
				{ number: 2, body: "§B1 §B2 §B3" },
				{ number: 3, body: "nothing either" },
			],
		});
		expect(r.order()).toEqual([1, 2, 3]);
	});

	it("carries the queue in --json", async () => {
		const r = await run(
			{
				issues: [
					{ number: 1, body: "§B9" },
					{ number: 2, body: "plain" },
					{ number: 3, body: "§B10", assignees: ["someone"] },
				],
				claims: { 3: "self" },
			},
			["--json"],
		);
		expect(r.json().docMapQueue).toEqual([1]);
	});

	it("prints no queue section when no body names an entry", async () => {
		const r = await run({ issues: [{ number: 1, body: "plain" }] });
		expect(r.out).not.toMatch(/DOC-MAP QUEUE/);
	});
});

describe("age points on the frontier row (#5880)", () => {
	const fx = {
		issues: [
			{ number: 1, body: "old", createdAt: daysAgo(15) },
			{ number: 2, body: "young", createdAt: daysAgo(1) },
		],
	};

	it("carries each row's age points into --json", async () => {
		const j = (await run(fx, ["--json"])).json();
		expect(
			j.frontier.map((r: { number: number; agePoints: number }) => [
				r.number,
				r.agePoints,
			]),
		).toEqual([
			[1, 2],
			[2, 0],
		]);
	});

	it("shows the AGE column, blank where the points are zero", async () => {
		const { out } = await run(fx);
		const rowOf = (n: number) =>
			out.split("\n").find((l) => l.startsWith(`#${n} `)) ?? "";
		const header = out.split("\n").find((l) => l.startsWith("#  ")) ?? "";
		const cell = (n: number) =>
			rowOf(n).slice(header.indexOf("AGE"), header.indexOf("REACH")).trim();
		expect(header).toContain("AGE");
		expect([cell(1), cell(2)]).toEqual(["2", ""]);
	});
});
