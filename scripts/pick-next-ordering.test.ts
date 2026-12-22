// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
	daysAgo,
	installPickNextHarness,
	run,
} from "./lib/pick-next-testkit.ts";

installPickNextHarness();

describe("ordering", () => {
	it("sorts an urgent above every non-bug, and reports who applied it", async () => {
		const r = await run({
			issues: [{ number: 1 }, { number: 2 }, { number: 3, labels: ["urgent"] }],
			deps: { 2: [] },
			timeline: {
				3: [{ label: "urgent", created_at: daysAgo(2), actor: "owner" }],
			},
		});
		expect(r.order()[0]).toBe(3);
		expect(r.out).toMatch(/#3\s+applied by owner 2d ago/);
	});

	it("ranks a descendant of an urgent map as urgent, with no label of its own (#2664)", async () => {
		const fx = {
			issues: [
				{ number: 1 },
				{ number: 10, labels: ["wayfinder:map", "urgent"] },
				{ number: 11, parent: 10 },
				{ number: 12, parent: 11 },
			],
			timeline: {
				10: [{ label: "urgent", created_at: daysAgo(10), actor: "owner" }],
			},
		};
		const rows = (await run(fx, ["--json"])).json().frontier;
		expect(rows.map((f: { number: number }) => f.number)).toEqual([12, 1]);
		expect(rows[0]).toMatchObject({
			urgent: true,
			urgentVia: { number: 10, path: ["#11", "#10"] },
			bug: false,
		});
		const text = await run(fx);
		expect(text.out).toMatch(
			/^ {2}#12 {2}urgent via #10 \(holds #11 → #10\)$/m,
		);
		expect(text.out).toMatch(/#12\s+via\s/);
	});

	it("flags an empty or whitespace-only body on the frontier under EMPTY BODY, naming each issue in text and JSON, excluding nothing (mantahostels#3443)", async () => {
		const fx = {
			issues: [
				{ number: 1, body: "Real work." },
				{ number: 2 },
				{ number: 3, body: " \n\t\n" },
			],
		};
		const text = await run(fx);
		expect(text.out).toMatch(/EMPTY BODY/);
		expect(text.out).toMatch(/^ {2}#2 {2}issue 2$/m);
		expect(text.out).toMatch(/^ {2}#3 {2}issue 3$/m);
		expect(text.out).not.toMatch(/^ {2}#1 {2}issue 1$/m);
		expect(text.order()).toEqual([1, 2, 3]);

		const json = (await run(fx, ["--json"])).json();
		expect(json.emptyBody).toEqual([
			{ number: 2, title: "issue 2" },
			{ number: 3, title: "issue 3" },
		]);
	});

	it("prints no EMPTY BODY block when every frontier body has text", async () => {
		const r = await run({ issues: [{ number: 1, body: "Real work." }] });
		expect(r.out).not.toMatch(/EMPTY BODY/);
	});

	it("ranks a map's last open child on depth plus closes, carrying both in --json (#3613)", async () => {
		const fx = {
			issues: [
				{ number: 2 },
				{ number: 3, parent: 2 },
				{ number: 4, parent: 2 },
				{ number: 10 },
				{ number: 11, parent: 10 },
			],
		};
		const rows = (await run(fx, ["--json"])).json().frontier;
		expect(rows.map((f: { number: number }) => f.number)).toEqual([11, 3, 4]);
		expect(rows[0]).toMatchObject({ depth: 1, closes: 1, reach: 1 });
		expect(rows[1]).toMatchObject({ depth: 1, closes: 0, reach: 1 });
	});

	it("ranks the deeper blocker of an urgent issue above the wider one (#3222)", async () => {
		const fx = {
			issues: [30, 31, 32, 33, 40, 41].map((number) => ({
				number,
				...(number === 30 ? { labels: ["urgent"] } : {}),
			})),
			deps: {
				30: [
					{ number: 31, state: "open" as const },
					{ number: 32, state: "open" as const },
				],
				31: [{ number: 33, state: "open" as const }],
				40: [{ number: 32, state: "open" as const }],
				41: [{ number: 32, state: "open" as const }],
			},
			timeline: {
				30: [{ label: "urgent", created_at: daysAgo(1), actor: "owner" }],
			},
		};
		const rows = (await run(fx, ["--json"])).json().frontier;
		expect(rows.map((f: { number: number }) => f.number)).toEqual([33, 32]);
		expect(rows[0]).toMatchObject({ urgent: true, depth: 2, reach: 2 });
		expect(rows[1]).toMatchObject({ urgent: true, depth: 1, reach: 3 });
	});

	it("ranks an urgent whose timeline is unreachable, saying its start is unrecorded", async () => {
		const r = await run({
			issues: [{ number: 1 }, { number: 3, labels: ["urgent"] }],
			failTimeline: [3],
		});
		expect(r.order()).toEqual([3, 1]);
		expect(r.out).toMatch(/^ {2}#3 {2}URGENT — start unrecorded$/m);
	});

	it("puts the goal band above reach, keeping the high-reach issue on screen", async () => {
		const r = await run(
			{
				issues: [{ number: 22 }, { number: 25 }, { number: 116 }],
				deps: { 25: [{ number: 22, state: "open" }] },
			},
			["--goal", "116"],
		);
		expect(r.order()).toEqual([116, 22]);
		expect(r.out).toMatch(/GOAL SET \(1\): #116/);
	});

	it("hands each frontier row's creation date to the merge across repos", async () => {
		const r = await run(
			{ issues: [{ number: 4, createdAt: "2026-01-02T03:04:05Z" }] },
			["--json"],
		);
		expect(r.json().frontier[0].createdAt).toBe("2026-01-02T03:04:05Z");
	});
});

describe("the takes: column", () => {
	it("shows each shortlisted issue's takes: value", async () => {
		const r = await run({
			issues: [
				{ number: 1, labels: ["takes:implement"] },
				{ number: 2, labels: ["takes:wayfinder"] },
			],
		});
		expect(r.out).toMatch(/^#1\s.*\simplement\s/m);
		expect(r.out).toMatch(/^#2\s.*\swayfinder\s/m);
		expect(r.out).toMatch(/TAKES/);
	});

	it("prints `none` rather than a blank when the label is missing", async () => {
		const r = await run({ issues: [{ number: 1 }] });
		expect(r.out).toMatch(/^#1\s.*\snone\s/m);
	});

	it("shows both when an issue wrongly carries two", async () => {
		const r = await run({
			issues: [{ number: 1, labels: ["takes:implement", "takes:triage"] }],
		});
		expect(r.out).toMatch(/implement\+triage/);
	});

	it("never lets the label reach the ordering", async () => {
		const r = await run({
			issues: [
				{ number: 9, labels: ["takes:human"] },
				{ number: 4 },
				{ number: 7, labels: ["takes:implement"] },
			],
		});
		expect(r.order()).toEqual([4, 7, 9]);
	});

	it("carries the value into --json", async () => {
		const r = await run(
			{ issues: [{ number: 1, labels: ["takes:to-spec"] }] },
			["--json"],
		);
		expect(r.json().frontier[0].takes).toEqual(["to-spec"]);
	});
});
