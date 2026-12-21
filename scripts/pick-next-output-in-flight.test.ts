// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
	installPickNextHarness,
	run,
	stubRepo,
} from "./lib/pick-next-testkit.ts";

installPickNextHarness();

describe("candidate-vs-in-flight collisions", () => {
	it("reports a candidate naming a file a claimed issue also names", async () => {
		stubRepo(["scripts/session-arbiter.js"]);
		const r = await run({
			issues: [
				{ number: 1, body: "extract `session-arbiter.js`'s store" },
				{
					number: 2,
					assignees: ["owner"],
					body: "`session-arbiter.js` reads an unreadable store",
				},
			],
			claims: { 2: "self" },
		});
		expect(r.order()).toEqual([1]);
		expect(r.out).toMatch(
			/in flight: #1 <-> #2 \(claimed by owner\) on scripts\/session-arbiter\.js/,
		);
	});

	it("restates the advisory limits when only an in-flight pair fires", async () => {
		stubRepo(["scripts/a.js"]);
		const r = await run({
			issues: [
				{ number: 1, body: "`scripts/a.js`" },
				{ number: 2, assignees: ["luc"], body: "`scripts/a.js`" },
			],
			claims: { 2: "self" },
		});
		expect(r.out).toMatch(/POSSIBLE FILE COLLISIONS/);
		expect(r.out).toMatch(/may\s+name a file it\s*\n?only refers to/);
		expect(r.out).toMatch(/naming no file can still collide/);
	});

	it("leaves an in-flight issue out of the shortlist and out of its pairs", async () => {
		stubRepo(["scripts/a.js"]);
		const r = await run({
			issues: [
				{ number: 1, body: "`scripts/a.js`" },
				{ number: 2, assignees: ["luc"], body: "`scripts/a.js`" },
				{ number: 3, body: "`scripts/a.js`" },
			],
			claims: { 2: "self" },
		});
		expect(r.order()).toEqual([1, 3]);
		expect(r.out).toMatch(/possible collision: #1 <-> #3 on scripts\/a\.js/);
		expect(r.out.match(/possible collision:/g)).toHaveLength(1);
		expect(r.out.match(/in flight:/g)).toHaveLength(2);
	});

	it("ignores an issue excluded for anything other than a claim", async () => {
		stubRepo(["scripts/a.js"]);
		const r = await run({
			issues: [
				{ number: 1, body: "`scripts/a.js`" },
				{ number: 2, body: "`scripts/a.js`" },
				{ number: 3, parent: 2, body: "unrelated" },
			],
			deps: { 1: [] },
		});
		expect(r.out).not.toMatch(/in flight:/);
	});

	it("carries the in-flight pairs into --json", async () => {
		stubRepo(["scripts/a.js"]);
		const j = (
			await run(
				{
					issues: [
						{ number: 1, body: "`scripts/a.js`" },
						{ number: 2, assignees: ["luc"], body: "`scripts/a.js`" },
					],
					claims: { 2: "self" },
				},
				["--json"],
			)
		).json();
		expect(j.inFlightCollisions).toEqual([
			{
				candidate: 1,
				inFlight: 2,
				claimedBy: ["luc"],
				claimedSession: "self",
				paths: ["scripts/a.js"],
			},
		]);
	});

	it("keeps claimedBy a list in --json and joins it only for the printed line", async () => {
		stubRepo(["scripts/a.js"]);
		const issues = [
			{ number: 1, body: "`scripts/a.js`" },
			{ number: 2, assignees: ["luc", "ada"], body: "`scripts/a.js`" },
		];
		const claims = { 2: "self" };
		expect((await run({ issues, claims })).out).toMatch(
			/\(claimed by luc, ada\)/,
		);
		expect(
			(await run({ issues, claims }, ["--json"])).json().inFlightCollisions[0]
				.claimedBy,
		).toEqual(["luc", "ada"]);
	});

	it("carries every in-flight pair into --json, past the print cap", async () => {
		stubRepo(["scripts/a.js"]);
		const issues = Array.from({ length: 25 }, (_, k) => ({
			number: k + 1,
			body: "`scripts/a.js`",
			assignees: k % 2 ? ["luc"] : undefined,
		}));
		const claims = Object.fromEntries(
			issues.filter((i) => i.assignees).map((i) => [i.number, "self"]),
		);
		expect(
			(await run({ issues, claims }, ["--json"])).json().inFlightCollisions
				.length,
		).toBe(13 * 12);
	});

	it("changes no shortlist order — it annotates, like the pairs it extends", async () => {
		stubRepo(["scripts/a.js"]);
		const bare = await run({ issues: [{ number: 4 }, { number: 7 }] });
		const annotated = await run({
			issues: [
				{ number: 4, body: "`scripts/a.js`" },
				{ number: 7 },
				{ number: 9, assignees: ["luc"], body: "`scripts/a.js`" },
			],
			claims: { 9: "self" },
		});
		expect(annotated.order()).toEqual(bare.order());
	});
});
