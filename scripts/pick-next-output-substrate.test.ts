// @vitest-environment node
import { describe, expect, it } from "vitest";
import { here } from "./lib/pick-next-output-testkit.ts";
import {
	installPickNextHarness,
	kit,
	run,
	stubRepo,
} from "./lib/pick-next-testkit.ts";
import { present } from "./lib/present-testkit.ts";
import { bodyHash, writeEntry } from "./lib/write-set-cache.js";

installPickNextHarness();

describe("the substrate-conflict graph (mantahostels#1002)", () => {
	const warm = (
		number: number,
		body: string,
		fields: Record<string, unknown>,
	) =>
		writeEntry(present(kit.repoRoot), {
			issue: number,
			bodyHash: bodyHash(body),
			trackedAtDerive: [],
			sizeBand: "M",
			gist: "what it does",
			...fields,
		});

	const block = (out: string) =>
		out.split("SUBSTRATE-CONFLICT GRAPH")[1]?.split("\nWRITE-SET CACHE")[0] ??
		"";

	it("names the pair sharing a file, and keeps the higher-ranked one", async () => {
		warm(1, "one", { writeSet: ["scripts/a.js"] });
		warm(2, "two", { writeSet: ["scripts/a.js"] });
		warm(3, "three", { writeSet: ["scripts/c.js"] });
		const r = await here({
			issues: [
				{ number: 1, body: "one" },
				{ number: 2, body: "two" },
				{ number: 3, body: "three" },
			],
		});
		expect(block(r.out)).toMatch(/#1 <-> #2 on scripts\/a\.js/);
		expect(block(r.out)).toMatch(/PROPOSED DISJOINT SET \(2\)[\s\S]*#1, #3/);
		expect(block(r.out)).toMatch(
			/not in it: #2 — #1 already in the set names scripts\/a\.js/,
		);
	});

	it("names the running session whose held file rules a candidate out", async () => {
		kit.oracleSessions = ["self", "worker"];
		kit.oracleNames = { worker: "Implement 900" };
		warm(1, "one", { writeSet: ["scripts/a.js"] });
		const r = await here({
			issues: [{ number: 1, body: "one" }],
			heldFiles: { "scripts/a.js": "worker" },
		});
		expect(block(r.out)).toMatch(/#1 — Implement 900 holds scripts\/a\.js/);
		expect(block(r.out)).toMatch(/PROPOSED DISJOINT SET \(0\)[\s\S]*empty/);
	});

	it("reports a doc-map-only overlap as stamp-sharing, and runs both", async () => {
		warm(1, "one", { writeSet: ["docs/doc-map.md"] });
		warm(2, "two", { writeSet: ["docs/doc-map.md"] });
		const r = await here({
			issues: [
				{ number: 1, body: "one" },
				{ number: 2, body: "two" },
			],
		});
		expect(block(r.out)).toMatch(
			/1 pair shares only docs\/doc-map\.md — a STAMP/,
		);
		expect(block(r.out)).not.toMatch(/candidate pairs naming one file/);
		expect(block(r.out)).toMatch(/PROPOSED DISJOINT SET \(2\)[\s\S]*#1, #2/);
	});

	it("prints a merge-test pair only where both sides are sized small", async () => {
		warm(1, "one", { writeSet: ["docs/doc-map.md"], sizeBand: "small" });
		warm(2, "two", { writeSet: ["docs/doc-map.md"], sizeBand: "small" });
		warm(3, "three", { writeSet: ["docs/doc-map.md"], sizeBand: "large" });
		const r = await here({
			issues: [
				{ number: 1, body: "one" },
				{ number: 2, body: "two" },
				{ number: 3, body: "three" },
			],
		});
		const pairs = block(r.out).split("merge-test pairs")[1] ?? "";
		expect(pairs).toMatch(/#1 \+ #2 on docs\/doc-map\.md/);
		expect(pairs.split("PROPOSED")[0]).not.toMatch(/#3/);
		expect(block(r.out)).toMatch(
			/disjoint edit targets, one `takes:` value and no `unclosedLaunch`, is\n {2}yours/,
		);
	});

	it("falls back to the paths a cold body names, and says none was predicted", async () => {
		stubRepo(["scripts/a.js"]);
		const r = await here({
			issues: [
				{ number: 1, body: "edits `scripts/a.js`" },
				{ number: 2, body: "edits `scripts/a.js` too" },
				{ number: 3, body: "names no file at all" },
			],
		});
		expect(block(r.out)).toMatch(/#1 <-> #2 on scripts\/a\.js/);
		expect(block(r.out)).toMatch(/no write-set predicted[\s\S]*#3/);
		expect(block(r.out)).toMatch(/PROPOSED DISJOINT SET \(2\)[\s\S]*#1, #3/);
	});

	it("summarises the conflicting pairs by file, hottest first", async () => {
		warm(1, "one", { writeSet: ["scripts/hot.js"] });
		warm(2, "two", { writeSet: ["scripts/hot.js"] });
		warm(3, "three", { writeSet: ["scripts/hot.js"] });
		const r = await here({
			issues: [
				{ number: 1, body: "one" },
				{ number: 2, body: "two" },
				{ number: 3, body: "three" },
			],
		});
		expect(block(r.out)).toMatch(/3 candidate pairs name one file, by file:/);
		expect(block(r.out)).toMatch(/scripts\/hot\.js — 3 pairs/);
	});

	it("agrees its verbs on the singular row", async () => {
		warm(1, "one", { writeSet: ["scripts/hot.js"] });
		warm(2, "two", { writeSet: ["scripts/hot.js"] });
		const r = await here({
			issues: [
				{ number: 1, body: "one" },
				{ number: 2, body: "two" },
			],
		});
		expect(block(r.out)).toMatch(/1 candidate pair names one file/);
		expect(block(r.out)).toMatch(/scripts\/hot\.js — 1 pair$/m);
	});

	it("says how many write-sets are the body's floor rather than a band read", async () => {
		stubRepo(["scripts/a.js"]);
		warm(1, "one", { writeSet: ["scripts/a.js"] });
		const r = await here({
			issues: [
				{ number: 1, body: "one" },
				{ number: 2, body: "also edits `scripts/a.js`" },
			],
		});
		expect(block(r.out)).toMatch(
			/1 of 2 write-sets above are the body's backticked/,
		);
	});

	it("truncates a session name long enough to push the file off the row", async () => {
		kit.oracleSessions = ["self", "worker"];
		kit.oracleNames = {
			worker:
				"Implement 922, 989: What replaces the per-push pricing rule once nothing is billed",
		};
		warm(1, "one", { writeSet: ["scripts/a.js"] });
		const r = await here({
			issues: [{ number: 1, body: "one" }],
			heldFiles: { "scripts/a.js": "worker" },
		});
		expect(block(r.out)).toMatch(
			/#1 — Implement 922, 989: What replaces… holds scripts\/a\.js/,
		);
		expect(block(r.out)).toMatch(
			/not in it: #1 — Implement 922, 989: What replaces… holds scripts\/a\.js/,
		);
		const j = (
			await run(
				{
					issues: [{ number: 1, body: "one" }],
					heldFiles: { "scripts/a.js": "worker" },
				},
				["--json"],
				{ ownRepo: true },
			)
		).json();
		expect(j.conflictGraph.inFlight[0].session).toBe(kit.oracleNames.worker);
	});

	it("carries the whole graph in --json", async () => {
		warm(1, "one", { writeSet: ["scripts/a.js"], sizeBand: "small" });
		warm(2, "two", { writeSet: ["scripts/a.js"], sizeBand: "small" });
		const r = await here(
			{
				issues: [
					{ number: 1, body: "one" },
					{ number: 2, body: "two" },
				],
			},
			["--json"],
		);
		const g = r.json().conflictGraph;
		expect(g.conflicts).toEqual([{ a: 1, b: 2, paths: ["scripts/a.js"] }]);
		expect(g.proposed).toEqual([1]);
		expect(g.mergeable).toEqual([{ a: 1, b: 2, paths: ["scripts/a.js"] }]);
		expect(g.stamps).toEqual(["docs/doc-map.md", "CLAUDE.md"]);
	});

	it("DISPATCHABLE FLOOR counts proposed members minus takes:human and takes:children", async () => {
		warm(1, "one", { writeSet: ["scripts/a.js"] });
		warm(2, "two", { writeSet: ["scripts/b.js"] });
		warm(3, "three", { writeSet: ["scripts/c.js"] });
		const issues = [
			{ number: 1, body: "one", labels: ["takes:implement"] },
			{ number: 2, body: "two", labels: ["takes:human"] },
			{ number: 3, body: "three", labels: ["takes:children"] },
		];
		const j = (await here({ issues }, ["--json"])).json();
		expect(j.conflictGraph.proposed).toEqual([1, 2, 3]);
		expect(j.dispatchableFloor).toBe(1);

		const r = await here({ issues });
		expect(r.out).toMatch(/DISPATCHABLE FLOOR: 1/);
	});

	it("refuses nothing: every candidate is still on the shortlist above", async () => {
		kit.oracleSessions = ["self", "worker"];
		warm(1, "one", { writeSet: ["scripts/a.js"] });
		warm(2, "two", { writeSet: ["scripts/a.js"] });
		const r = await here({
			issues: [
				{ number: 1, body: "one" },
				{ number: 2, body: "two" },
			],
			heldFiles: { "scripts/a.js": "worker" },
		});
		expect(r.status).toBe(0);
		expect(r.order()).toEqual([1, 2]);
		expect(block(r.out)).toMatch(/NOT a substrate call/);
		expect(block(r.out)).toMatch(/candidate for that test, never its verdict/);
	});

	it("keeps every file claim where the oracle could not be read, and says so", async () => {
		kit.oracleFails = true;
		warm(1, "one", { writeSet: ["scripts/a.js"] });
		const r = await here({
			issues: [{ number: 1, body: "one" }],
			heldFiles: { "scripts/a.js": "whoever" },
		});
		expect(block(r.out)).toMatch(/ruled out by a running session/);
		expect(block(r.out)).toMatch(/CLAIMS DEGRADED/);
		expect(block(r.out)).toMatch(/may be free/);
	});

	describe("bandReadRequired — skip the band read when empty (mantahostels#1485)", () => {
		it("is false and says so where nothing is nominated and nothing is cold", async () => {
			warm(1, "one", { writeSet: ["scripts/a.js"], sizeBand: "small" });
			const r = await here({ issues: [{ number: 1, body: "one" }] }, [
				"--json",
			]);
			expect(r.json().bandReadRequired).toBe(false);
			const text = await here({ issues: [{ number: 1, body: "one" }] });
			expect(block(text.out)).toMatch(/NO BAND READ REQUIRED THIS RUN/);
		});

		it("is true where the nomination list is non-empty", async () => {
			stubRepo(["scripts/a.js"]);
			const r = await here(
				{
					issues: [
						{ number: 1, body: "edits `scripts/a.js`" },
						{ number: 2, body: "also edits `scripts/a.js`" },
					],
				},
				["--json"],
			);
			expect(r.json().conflictGraph.nominated.length).toBeGreaterThan(0);
			expect(r.json().bandReadRequired).toBe(true);
			const text = await here({
				issues: [
					{ number: 1, body: "edits `scripts/a.js`" },
					{ number: 2, body: "also edits `scripts/a.js`" },
				],
			});
			expect(block(text.out)).toMatch(/BAND READ REQUIRED THIS RUN/);
		});
	});
});
