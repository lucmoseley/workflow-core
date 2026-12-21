// @vitest-environment node
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	writeAdopterCheckout,
	writeIssueClaim,
} from "./lib/claim-store-testkit.ts";
import {
	type Issue,
	installPickNextHarness,
	kit,
	kitHome,
	run,
	stubRepo,
} from "./lib/pick-next-testkit.ts";

installPickNextHarness();

describe("an assignment is real only where a live session claimed it (mantahostels#645)", () => {
	it("excludes an assigned issue whose claim's session is live", async () => {
		kit.oracleSessions = ["self", "alice"];
		const r = await run({
			issues: [{ number: 1, assignees: ["owner"] }, { number: 2 }],
			claims: { 1: "alice" },
		});
		expect(r.order()).toEqual([2]);
		expect(r.out).toMatch(/#1\s+.*claimed by owner/);
	});

	it("names the assignments it decided to ignore, rather than dropping them silently", async () => {
		const r = await run({ issues: [{ number: 1, assignees: ["owner"] }] });
		expect(r.out).toMatch(/ASSIGNED BUT UNCLAIMED \(1\) — treated as takeable/);
		expect(r.out).toMatch(/#1\s+owner/);
		expect(r.out).toMatch(/session-arbiter\.js claim-issue <n>/);
	});

	it("says nothing about unclaimed assignments when there are none", async () => {
		kit.oracleSessions = ["self", "alice"];
		const r = await run({
			issues: [{ number: 1, assignees: ["owner"] }],
			claims: { 1: "alice" },
		});
		expect(r.out).not.toMatch(/ASSIGNED BUT UNCLAIMED/);
	});

	it("keeps every claim standing when the oracle will not answer", async () => {
		kit.oracleFails = true;
		const r = await run({
			issues: [{ number: 1, assignees: ["owner"] }, { number: 2 }],
			claims: { 1: "alice" },
		});
		expect(r.order()).toEqual([2]);
		expect(r.out).toMatch(/CLAIMS DEGRADED/);
		expect(r.out).toMatch(/kept rather than narrowing the live set/);
	});

	it("warns a corrupt claim record apart from a wholly unread store (mantahostels#1186)", async () => {
		kit.oracleSessions = ["self", "alice"];
		const r = await run({
			issues: [{ number: 1 }, { number: 2 }],
			claims: { 1: "alice" },
			corruptClaim: true,
		});
		expect(r.order()).toEqual([2]);
		expect(r.out).toMatch(/CLAIMS DEGRADED/);
		expect(r.out).toMatch(/could not be read, so what is shown as claimed/);
		expect(r.out).not.toMatch(/No claim was read/);
	});

	it("still offers an unclaimed assignment when the oracle will not answer", async () => {
		kit.oracleFails = true;
		const r = await run({ issues: [{ number: 1, assignees: ["owner"] }] });
		expect(r.order()).toEqual([1]);
	});

	it("carries the unclaimed assignments and the degraded read into --json", async () => {
		kit.oracleFails = true;
		const j = (
			await run(
				{
					issues: [
						{ number: 1, assignees: ["owner"] },
						{ number: 2, assignees: ["ada"] },
					],
					claims: { 2: "alice" },
				},
				["--json"],
			)
		).json();
		expect(j.assignedUnclaimed).toEqual([
			{ number: 1, title: "issue 1", assignees: ["owner"] },
		]);
		expect(j.claimsDegraded.claimsKept).toBe(true);
		expect(j.claimsDegraded.why).toMatch(/agents --json/);
	});

	it("pairs a candidate with a live claim that carries no assignee", async () => {
		kit.oracleSessions = ["self", "alice"];
		stubRepo(["scripts/a.js"]);
		const r = await run({
			issues: [
				{ number: 1, body: "`scripts/a.js`" },
				{ number: 2, body: "`scripts/a.js`" },
			],
			claims: { 2: "alice" },
		});
		expect(r.out).toMatch(/in flight: #1 <-> #2 \(claimed by session alice\)/);
	});
});

/* #2310 */
describe("a live claim on an issue's parent holds the issue too", () => {
	const thereUrl = "https://api.github.com/repos/o/there";
	const claudeConfig = () => path.join(kitHome(), ".claude");

	it("excludes a child of a live-claimed map, naming parent and holder", async () => {
		kit.oracleSessions = ["self", "alice"];
		kit.oracleNames = { alice: "Wayfinder 20: chart" };
		const r = await run({
			issues: [
				{ number: 20, labels: ["wayfinder:map"] },
				{ number: 21, parent: 20 },
				{ number: 22 },
			],
			claims: { 20: "alice" },
		});
		expect(r.order()).toEqual([22]);
		expect(r.out).toMatch(
			/#21\s+.*parent map #20 by session Wayfinder 20: chart/,
		);
		expect(r.calls().filter((c) => c.includes("/parent"))).toEqual([]);
	});

	it("offers a child whose live-claimed parent is no map", async () => {
		kit.oracleSessions = ["self", "alice"];
		const r = await run({
			issues: [
				{ number: 20, labels: ["kind:spec"] },
				{ number: 21, parent: 20 },
			],
			claims: { 20: "alice" },
		});
		expect(r.order()).toEqual([21]);
	});

	const thereMap = { url: `${thereUrl}/issues/7`, labels: ["wayfinder:map"] };

	const otherCheckout = (home: string, claims: Record<number, string>) => {
		const at = path.join(home, "there");
		writeAdopterCheckout(at, "o/there");
		for (const [n, sessionId] of Object.entries(claims))
			writeIssueClaim(claudeConfig(), at, Number(n), sessionId);
		return at;
	};

	it("reads a parent in another repo from that repo's own store", async () => {
		kit.oracleSessions = ["self", "alice"];
		const home = path.join(kit.dir, "adopters");
		otherCheckout(home, { 7: "alice" });
		const r = await run(
			{
				parents: { 21: thereMap },
				issues: [
					{ number: 7 },
					{
						number: 21,
						parentUrl: `${thereUrl}/issues/7`,
						repoUrl: "https://api.github.com/repos/o/r",
					},
					{ number: 22 },
				],
			},
			[],
			{ env: { HOME: home } },
		);
		expect(r.order()).toEqual([7, 22]);
		expect(r.out).toMatch(/#21\s+.*parent map o\/there#7 by session alice/);
	});

	it("offers the child with a WARN where the parent repo's store cannot be found", async () => {
		kit.oracleSessions = ["self", "alice"];
		const r = await run(
			{
				parents: { 21: thereMap },
				issues: [
					{
						number: 21,
						parentUrl: `${thereUrl}/issues/7`,
						repoUrl: "https://api.github.com/repos/o/r",
					},
				],
			},
			[],
		);
		expect(r.order()).toEqual([21]);
		expect(r.out).toContain(
			`WARN: no checkout under ${kitHome()} tracks o/there, so the claim on parent o/there#7 was not read.`,
		);
	});
});

describe("a claim is reported the same way to a person and to a machine (mantahostels#708)", () => {
	const sharing = (): Issue[] => {
		stubRepo(["scripts/a.js"]);
		return [
			{ number: 1, body: "`scripts/a.js`" },
			{ number: 2, body: "`scripts/a.js`" },
		];
	};

	it("names the claim's session in --json where there is no assignee to name", async () => {
		kit.oracleSessions = ["self", "alice"];
		const j = (
			await run({ issues: sharing(), claims: { 2: "alice" } }, ["--json"])
		).json();
		expect(j.inFlightCollisions[0].claimedBy).toEqual([]);
		expect(j.inFlightCollisions[0].claimedSession).toBe("alice");
	});

	it("names the holding session rather than printing a bare id", async () => {
		kit.oracleSessions = ["self", "alice"];
		kit.oracleNames = { alice: "Implement 708" };
		const r = await run({
			issues: [{ number: 1 }, { number: 2 }],
			claims: { 1: "alice" },
		});
		expect(r.out).toMatch(/#1\s+.*claimed by session Implement 708/);
	});

	it("hedges the in-flight pair on a degraded read too", async () => {
		kit.oracleFails = true;
		const r = await run({ issues: sharing(), claims: { 2: "alice" } });
		expect(r.out).toMatch(
			/in flight: #1 <-> #2 \(claimed by session alice, liveness unread\)/,
		);
	});
});
