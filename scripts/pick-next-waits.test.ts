// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
	daysAgo,
	expectGraphqlReadsOnly,
	installPickNextHarness,
	restCalls,
	run,
} from "./lib/pick-next-testkit.ts";

installPickNextHarness();

describe("the waiting:external escalation", () => {
	const buildWaiting = (n: number, days: number) => ({
		[n]: [
			{
				label: "waiting:external",
				created_at: daysAgo(days),
				actor: "owner",
			},
		],
	});

	it("lifts a stalled wait above a higher-reach issue, and prints the days", async () => {
		const r = await run({
			issues: [
				{ number: 1, labels: ["waiting:external"] },
				{ number: 2 },
				{ number: 3 },
			],
			deps: { 3: [{ number: 2, state: "open" }] },
			timeline: buildWaiting(1, 40),
		});
		expect(r.order()).toEqual([1, 2]);
		expect(r.out).toMatch(/^#1\s+40d!\s/m);
		expect(r.out).toMatch(/#1\s+40d, since .* by owner — STALLED, ranked up/);
	});

	it("still shows the wait on an issue the shortlist excludes", async () => {
		const r = await run({
			issues: [
				{ number: 85, labels: ["waiting:external"], assignees: ["owner"] },
				{ number: 2 },
			],
			claims: { 85: "self" },
			timeline: buildWaiting(85, 44),
		});
		expect(r.order()).not.toContain(85);
		expect(r.out).toMatch(/#85\s+44d, since/);
		expect(r.out).toMatch(/not in the shortlist: claimed by owner/);
	});

	it("leaves the rank untouched when the label's start is unreadable", async () => {
		const r = await run({
			issues: [
				{ number: 1, labels: ["waiting:external"] },
				{ number: 2 },
				{ number: 3 },
			],
			deps: { 3: [{ number: 2, state: "open" }] },
			failTimeline: [1],
		});
		expect(r.order()).toEqual([2, 1]);
		expect(r.out).toMatch(/^#1\s+\?\s/m);
		expect(r.out).toMatch(/#1\s+age unknown \(.*\) — rank untouched/);
	});

	it("reads the timeline once for an issue carrying both age-sensitive labels", async () => {
		const r = await run({
			issues: [{ number: 1, labels: ["waiting:external", "urgent"] }],
			timeline: {
				1: [
					{ label: "waiting:external", created_at: daysAgo(40), actor: "a" },
					{ label: "urgent", created_at: daysAgo(1), actor: "a" },
				],
			},
		});
		expect(r.calls().filter((c) => /timeline/.test(c))).toHaveLength(1);
		expect(r.out).toMatch(/^#1\s+yes\s+40d!\s/m);
	});

	it("never writes the label — no method, no labels endpoint", async () => {
		const r = await run({
			issues: [{ number: 1, labels: ["waiting:external"] }],
			timeline: buildWaiting(1, 60),
		});
		for (const call of r.calls())
			expect(call).not.toMatch(/(^|\s)(-X|--method)(\s|$)/);
		expect(restCalls(r.calls()).join("\n")).not.toMatch(/labels/);
		expectGraphqlReadsOnly(r.calls());
	});

	it("carries the wait into --json, excluded issues included", async () => {
		const r = await run(
			{
				issues: [
					{ number: 85, labels: ["waiting:external"], assignees: ["luc"] },
					{ number: 90, labels: ["waiting:external"] },
				],
				claims: { 85: "self" },
				timeline: { ...buildWaiting(85, 44), ...buildWaiting(90, 2) },
			},
			["--json"],
		);
		const w = r.json().waiting;
		expect(w.map((x: { number: number }) => x.number)).toEqual([85, 90]);
		expect(w[0].stalled).toBe(true);
		expect(w[0].excluded).toBe("claimed by luc");
		expect(w[1].stalled).toBe(false);
		expect(w[1].excluded).toBe(null);
	});
});

describe("the parked label", () => {
	const buildParked = (n: number, days: number) => ({
		[n]: [{ label: "parked", created_at: daysAgo(days), actor: "owner" }],
	});

	it("keeps a parked ticket choosable and lists it under PARKED with its age", async () => {
		const r = await run({
			issues: [
				{ number: 1, labels: ["takes:wayfinder", "parked"] },
				{ number: 2, labels: ["takes:implement"] },
			],
			timeline: buildParked(1, 3),
		});
		expect([...r.order()].sort()).toEqual([1, 2]);
		expect(r.out).toMatch(/^PARKED — /m);
		expect(r.out).toMatch(/#1\s+3d, since \S+/);
		expect(r.out).toMatch(
			/Choosable here unless marked\. An away-mode refill loop skips them all; a\n {2}normal-mode one resumes each not marked held ahead of new work, oldest park first\./,
		);
		expect(r.out).toMatch(/open tally +2 open, 2 frontier/);
	});

	it("puts a parked ticket on the --json frontier and in its parked list", async () => {
		const r = await run(
			{
				issues: [{ number: 1, labels: ["parked"] }, { number: 2 }],
				timeline: buildParked(1, 3),
			},
			["--json"],
		);
		const j = r.json();
		expect(j.frontier.map((x: { number: number }) => x.number)).toContain(1);
		expect(j.parked.map((x: { number: number }) => x.number)).toEqual([1]);
	});

	it("puts a gated parked ticket on the resume-only list, off the frontier, and says so under PARKED (#8276)", async () => {
		const fx = {
			issues: [
				{
					number: 1,
					labels: ["parked", "takes:implement"],
					body: "**Gated until:** 2099-01-01 — waiting on Bunkward",
				},
				{ number: 2 },
				{ number: 3, labels: ["parked"], assignees: ["owner"] },
				{
					number: 4,
					labels: ["parked", "takes:implement"],
					body: "**Gated on:** the first booking lands — abandon if: the booking page is retired",
				},
			],
			claims: { 3: "self" },
			timeline: {
				...buildParked(1, 3),
				...buildParked(3, 2),
				...buildParked(4, 1),
			},
		};
		const j = (await run(fx, ["--json"])).json();
		expect(j.frontier.map((x: { number: number }) => x.number)).toEqual([2]);
		expect(j.resumeOnly).toEqual(
			[1, 4].map((number) =>
				expect.objectContaining({
					number,
					labels: ["parked", "takes:implement"],
					parkedAt: expect.any(String),
				}),
			),
		);
		const { out } = await run(fx);
		expect(out).toMatch(
			/#1 .*\n {4}not choosable: gated until 2099-01-01 .* — a normal-mode loop still resumes its session/,
		);
		expect(out).toMatch(/#3 .*\n {4}held: claimed by/);
	});

	it("lists a parked ticket another limb excludes, oldest park first", async () => {
		const r = await run(
			{
				issues: [
					{ number: 1, labels: ["parked"] },
					{ number: 2, labels: ["parked"], assignees: ["owner"] },
				],
				claims: { 2: "self" },
				timeline: { ...buildParked(1, 1), ...buildParked(2, 9) },
			},
			["--json"],
		);
		const p = r.json().parked;
		expect(p.map((x: { number: number }) => x.number)).toEqual([2, 1]);
		expect(p[0].days).toBe(9);
		expect(p[0].ageUnknown).toBe(null);
	});

	it("says the age is unknown where the timeline is unreadable", async () => {
		const r = await run({
			issues: [{ number: 1, labels: ["parked"] }, { number: 2 }],
			failTimeline: [1],
		});
		expect(r.out).toMatch(/#1\s+age unknown \(/);
	});
});
