// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { writeAdopterCheckout } from "./lib/claim-store-testkit.ts";
import {
	installPickNextHarness,
	kit,
	kitHome,
	run,
} from "./lib/pick-next-testkit.ts";
import { buildRowPrompt } from "./lib/unclosed-launch.js";

installPickNextHarness();

describe("readiness", () => {
	it("drops an issue with an open blocker and keeps one whose blocker closed", async () => {
		const r = await run({
			issues: [{ number: 1 }, { number: 2 }, { number: 3 }],
			deps: {
				2: [{ number: 1, state: "open" }],
				3: [{ number: 99, state: "closed" }],
			},
		});
		expect(r.order()).toContain(3);
		expect(r.order()).not.toContain(2);
		expect(r.out).toMatch(/#2\s+.*blocked by #1/);
	});

	it("ignores issue_dependencies_summary.blocked_by — the mantahostels#19 staleness trap", async () => {
		const r = await run({
			issues: [{ number: 18 }, { number: 19, summaryBlockedBy: 0 }],
			deps: { 19: [{ number: 18, state: "open" }] },
		});
		expect(r.order()).not.toContain(19);
		expect(r.out).toMatch(/#19\s+.*blocked by #18/);
	});

	it("carries a blocker naming no issue number, and excludes nothing on it", async () => {
		const r = await run(
			{
				issues: [
					{
						number: 9,
						body: "Standalone work. **Blocked on the `seed-listings` roadmap card** — meaningless against an empty table.",
					},
				],
			},
			["--json"],
		);
		const entry = r
			.json()
			.proseBlocked.find((p: { number: number }) => p.number === 9) as {
			named: string[];
			unparsed: string[];
		};
		expect(entry.named).toEqual([]);
		expect(entry.unparsed).toEqual([
			"**Blocked on the `seed-listings` roadmap card** — meaningless against an empty table.",
		]);
		expect(
			r.json().frontier.map((f: { number: number }) => f.number),
		).toContain(9);
	});

	it("marks a frontier row whose latest loop launch committed and did not close, and carries the loop's verify prompt as its launch prompt (#3782, #4351)", async () => {
		const refill = path.join(kit.dir, "refill");
		fs.mkdirSync(refill);
		fs.writeFileSync(
			path.join(refill, ".refill-loop-state.json"),
			JSON.stringify({
				launches: [
					{
						root: kit.repoRoot,
						issues: [9],
						prompt: "/implement 9",
						seat: "/home/u/.claude",
						jobId: "job9",
						launchedAt: Date.parse("2026-10-29T18:00:00Z"),
						finishedAt: Date.parse("2026-10-29T19:00:00Z"),
						sessionId: "s9",
						acts: { commit: 1 },
					},
				],
			}),
		);
		const r = await run(
			{
				issues: [
					{ number: 7 },
					{ number: 8, labels: ["takes:implement"] },
					{ number: 9, labels: ["takes:implement"] },
				],
			},
			["--json"],
			{
				env: { WFC_REFILL_DIR: refill },
			},
		);
		const rows = r.json().frontier;
		const row = (n: number) =>
			rows.find((f: { number: number }) => f.number === n);
		const of = (n: number) => row(n).unclosedLaunch;
		expect(of(8)).toBeNull();
		expect(row(7).prompt).toBeNull();
		expect(row(8).prompt).toBe("/implement 8");
		const verify9 = buildRowPrompt(
			{ root: "r", number: 9, takes: ["implement"] },
			[
				{
					root: "r",
					issues: [9],
					prompt: "/implement 9",
					finishedAt: 1,
					acts: { commit: 1 },
				},
			],
		);
		expect(row(9).prompt).toBe(verify9);
		expect(
			r.json().summary.proposed.map((p: { prompt: string | null }) => p.prompt),
		).toEqual([null, "/implement 8", verify9]);
		expect(of(9)).toEqual({
			launchedAt: "2026-10-29T18:00:00.000Z",
			sessionId: "s9",
			acts: { commit: 1 },
		});
	});

	it("carries every prose blocker in --json, resolved or not", async () => {
		const r = await run(
			{
				issues: [
					{ number: 1 },
					{ number: 2, body: "**Blocked on** #1." },
					{ number: 3, body: "**Blocked on** #831." },
				],
			},
			["--json"],
		);
		expect(r.json().proseBlocked).toEqual([
			{
				number: 2,
				title: "issue 2",
				named: ["#1"],
				open: ["#1"],
				closed: [],
				unreadable: [],
				unparsed: [],
			},
			{
				number: 3,
				title: "issue 3",
				named: ["#831"],
				open: [],
				closed: ["#831"],
				unreadable: [],
				unparsed: [],
			},
		]);
	});

	it("prints a marker in another repo whose read fails as unreadable and held", async () => {
		const text = await run({
			issues: [{ number: 2, body: "**Blocked on** o/x#5." }],
		});
		expect(text.out).toMatch(/#2\s+names o\/x#5 — o\/x#5 unreadable, held \(/);
	});

	it("prints the prose self-gate block, split by still-open and resolved", async () => {
		const r = await run({
			issues: [
				{ number: 1 },
				{ number: 2, body: "**Blocked on** #1." },
				{ number: 3, body: "**Blocked on** #831." },
			],
		});
		expect(r.out).toMatch(/PROSE SELF-GATES/);
		expect(r.out).toMatch(/#2\s+names #1 — still blocked by #1/);
		expect(r.out).toMatch(
			/#3\s+names #831 — every named issue is closed, resolved/,
		);
	});

	it("says nothing about prose self-gates when no body carries one", async () => {
		const r = await run({ issues: [{ number: 1 }] });
		expect(r.out).not.toMatch(/PROSE SELF-GATES/);
	});

	it("pulls in the open end of a foreign chain, held where no checkout tracks its repo (#2427)", async () => {
		const fx = {
			issues: [{ number: 1 }],
			deps: { 1: [{ number: 10, state: "open" as const, repo: "o/y" }] },
			foreignDeps: {
				"o/y#10": [{ number: 20, state: "open" as const, repo: "o/z" }],
			},
		};
		const r = await run(fx, ["--json"]);
		expect(r.json().pulledIn).toEqual([
			expect.objectContaining({
				repo: "o/z",
				number: 20,
				reach: 1,
				holds: ["o/r#1"],
				root: null,
				held: `no checkout under ${kitHome()} tracks o/z`,
			}),
		]);
		const text = await run(fx);
		expect(text.out).toMatch(
			/PULLED IN FROM OTHER REPOS[\s\S]*o\/z#20\s+depth 1\s+reach 1\s+holds o\/r#1\s+HELD OUTSIDE THE LOOP: no checkout under \S+ tracks o\/z/,
		);
	});

	it("offers a pulled-in blocker from the checkout tracking its repo (#2427)", async () => {
		const home = path.join(kit.dir, "adopters");
		const z = path.join(home, "z");
		writeAdopterCheckout(z, "o/z");
		const r = await run(
			{
				issues: [{ number: 1 }],
				deps: { 1: [{ number: 20, state: "open" as const, repo: "o/z" }] },
			},
			["--json"],
			{ env: { HOME: home } },
		);
		expect(r.json().pulledIn[0]).toMatchObject({ root: z, held: null });
	});

	it("never calls the /dependencies/blocking endpoint", async () => {
		const r = await run({ issues: [{ number: 1 }, { number: 2 }] });
		expect(r.calls().join("\n")).not.toMatch(/dependencies\/blocking/);
	});
});

describe("what counts as work", () => {
	it("reads an empty sub-issues answer as unreadable, not as no children (#3658)", async () => {
		const r = await run({
			issues: [{ number: 40, openSubIssues: 1 }, { number: 41 }],
			emptySubIssues: [40],
		});
		expect(r.order()).toEqual([41]);
	});

	it("reads a sub-issues answer listing a row that is no issue as unreadable, naming why (#3658)", async () => {
		const r = await run({
			issues: [{ number: 40, openSubIssues: 1 }, { number: 41 }],
			brokenSubIssues: [40],
		});
		expect(r.order()).toEqual([41]);
		expect(r.out).toMatch(
			/sub-issues unreadable \(GitHub listed a sub-issue that is not an issue\)/,
		);
	});

	it("drops pull requests, which share the issue number space", async () => {
		const r = await run({
			issues: [{ number: 1 }, { number: 2, pull_request: { url: "x" } }],
		});
		expect(r.order()).toEqual([1]);
		expect(r.out).toMatch(/OPEN ISSUES: 1/);
	});
});
