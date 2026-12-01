// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { Graph, NotLaunchedRow } from "./pick-next-accounting.js";
import {
	dispatchableFloorOf,
	noCommandOf,
	notLaunchedOf,
	notProposedLines,
	openTallyOf,
	summaryOf,
} from "./pick-next-accounting.js";

const buildIssue = (number: number, takes: string[] = ["implement"]) => ({
	number,
	takes,
});
const buildGraph = (
	over: Partial<
		Pick<Graph, "proposed" | "dropped" | "mergeable" | "candidates">
	> = {},
) => ({
	proposed: [],
	dropped: [],
	mergeable: [],
	candidates: [],
	...over,
});
const buildCandidate = (number: number, writeSet: string[]) => ({
	number,
	writeSet,
	source: "cache",
	sizeBand: null,
	unrevalidated: false,
});
const buildLaunchState = (
	over: Partial<Parameters<typeof notLaunchedOf>[0]>,
) => ({
	frontier: [],
	graph: buildGraph(),
	admission: { freeSlots: 10, admit: true },
	noCommand: [],
	retroBundles: [],
	...over,
});
const reasons = (rows: { number: number; reason: string }[]) =>
	Object.fromEntries(rows.map((r) => [r.number, r.reason]));

describe("why a frontier issue did not launch (#591)", () => {
	it("cuts the set below the slot count as no admission slot", () => {
		const rows = notLaunchedOf(
			buildLaunchState({
				frontier: [1, 2, 3, 4, 5].map((n) => buildIssue(n)),
				graph: buildGraph({ proposed: [1, 2, 3, 4, 5] }),
				admission: { freeSlots: 2, admit: true },
			}),
		);
		expect(reasons(rows)).toEqual({
			3: "no admission slot",
			4: "no admission slot",
			5: "no admission slot",
		});
		expect(rows[0].detail).toEqual({ slots: 2, freeSlots: 2 });
	});

	it("gives an issue matching two reasons the earlier one", () => {
		const rows = notLaunchedOf(
			buildLaunchState({
				frontier: [buildIssue(1, ["human"])],
				graph: buildGraph({
					dropped: [
						{
							number: 1,
							why: "worker holds scripts/held.js",
							kind: "held",
							paths: ["scripts/held.js"],
							heldBy: "worker",
							sessionId: "worker",
						},
					],
				}),
				noCommand: [1],
			}),
		);
		expect(reasons(rows)).toEqual({ 1: "no command" });
	});

	it("counts an issue merged into a set member's line as launched", () => {
		const rows = notLaunchedOf(
			buildLaunchState({
				frontier: [buildIssue(1), buildIssue(2)],
				graph: buildGraph({
					proposed: [1],
					dropped: [
						{
							number: 2,
							why: "#1 already in the set names scripts/a.js",
							kind: "clash",
							with: 1,
							paths: ["scripts/a.js"],
						},
					],
					mergeable: [{ a: 1, b: 2, paths: ["scripts/a.js"] }],
				}),
			}),
		);
		expect(rows).toEqual([]);
	});

	it("lists a dropped issue whose mergeable partner is not the one it clashed with", () => {
		const rows = notLaunchedOf(
			buildLaunchState({
				frontier: [buildIssue(1), buildIssue(2), buildIssue(3)],
				graph: buildGraph({
					proposed: [1, 2],
					dropped: [
						{
							number: 3,
							why: "#1 already in the set names scripts/a.js",
							kind: "clash",
							with: 1,
							paths: ["scripts/a.js"],
						},
					],
					mergeable: [{ a: 2, b: 3, paths: [] }],
				}),
			}),
		);
		expect(rows).toEqual([
			{
				number: 3,
				reason: "shares a file",
				detail: { with: 1, file: "scripts/a.js", provisional: true },
			},
		]);
	});

	it("launches retro findings as bundles, one slot each (#1105)", () => {
		const bundles = [
			[10, 11, 12, 13, 14],
			[15, 16, 17, 18],
		];
		const frontier = [...bundles.flat(), 30].map((n) =>
			buildIssue(n, ["triage"]),
		);
		const g = buildGraph({ proposed: [30] });
		expect(
			notLaunchedOf(
				buildLaunchState({
					frontier,
					graph: g,
					admission: { freeSlots: 3, admit: true },
					retroBundles: bundles.map((issues) => ({ issues })),
				}),
			),
		).toEqual([]);
		expect(dispatchableFloorOf(g, frontier, bundles)).toBe(3);
	});
});

describe("the DISPATCHABLE FLOOR (mantahostels#1507)", () => {
	it("counts proposed members minus takes:human and takes:children", () => {
		const frontier = [
			buildIssue(1),
			buildIssue(2, ["human"]),
			buildIssue(3, ["children"]),
		];
		expect(
			dispatchableFloorOf(buildGraph({ proposed: [1, 2, 3] }), frontier, []),
		).toBe(1);
	});
});

describe("the open-issue tally (#591)", () => {
	it("tallies each issue under the category its exclusion names (#4381)", () => {
		const enriched: Parameters<typeof openTallyOf>[0]["enriched"] = [
			{ number: 1, exclusionCategory: null },
			{ number: 2, exclusionCategory: "gated" },
			{ number: 3, exclusionCategory: "already dispatched" },
			{ number: 4, exclusionCategory: "degraded" },
		];
		const tally = openTallyOf({ enriched, frontier: [enriched[0]] });
		const count = (name: string) =>
			tally.categories.find((c: { category: string }) => c.category === name);
		expect(count("gated")).toEqual({
			category: "gated",
			count: 1,
			numbers: [2],
		});
		expect(count("already dispatched")).toEqual({
			category: "already dispatched",
			count: 1,
			numbers: [3],
		});
		expect(count("degraded")).toEqual({
			category: "degraded",
			count: 1,
			numbers: [4],
		});
		expect(tally.frontier).toBe(1);
	});
});

describe("the band no command opens (mantahostels#1626)", () => {
	it("counts a takes:human issue, which no /-command opens", () => {
		const r = noCommandOf([buildIssue(1), buildIssue(2, ["human"])], new Map());
		expect(r.noCommand.map((i: { number: number }) => i.number)).toEqual([2]);
	});

	it("names no rotted container where the band is takes:human alone", () => {
		const r = noCommandOf([buildIssue(1), buildIssue(2, ["human"])], new Map());
		expect(r.rottedContainers).toEqual([]);
	});

	it("counts a takes:children container whose last child has closed", () => {
		const r = noCommandOf(
			[buildIssue(1), buildIssue(2, ["children"])],
			new Map(),
		);
		expect(r.noCommand.map((i: { number: number }) => i.number)).toEqual([2]);
		expect(r.rottedContainers).toEqual([2]);
	});

	it("counts nothing for a container still holding an open child", () => {
		const r = noCommandOf([buildIssue(1, ["children"])], new Map([[1, 1]]));
		expect(r).toEqual({ noCommand: [], rottedContainers: [] });
	});
});

describe("the §6 summary (mantahostels#1001)", () => {
	const run = (over: Partial<Parameters<typeof summaryOf>[0]>) =>
		summaryOf({
			enriched: [],
			frontier: [],
			shown: [],
			admission: { admit: true, freeSlots: 1 },
			reclaimable: { ok: true, count: 0 },
			cacheState: { warm: [], provisional: [], cold: [] },
			graph: buildGraph(),
			degraded: [],
			dispatched: { why: null },
			stranded: { ok: true, stranded: 0, carrying: null, strandedWorktrees: 0 },
			noCommandCount: 0,
			rottedContainers: [],
			...over,
		});

	it("names the frontier issues whose takes: label is missing or doubled", () => {
		const frontier = [
			buildIssue(1, []),
			buildIssue(2, ["implement", "triage"]),
			buildIssue(3),
		];
		expect(run({ frontier, shown: frontier }).labelDefects).toEqual([
			{ number: 1, takes: [] },
			{ number: 2, takes: ["implement", "triage"] },
		]);
	});

	it("reports a label defect on a frontier issue --limit cut from the table (mantahostels#3363)", () => {
		const frontier = [buildIssue(1), buildIssue(2, [])];
		const s = run({ frontier, shown: frontier.slice(0, 1) });
		expect(s.shown).toBe(1);
		expect(s.labelDefects).toEqual([{ number: 2, takes: [] }]);
	});

	it("gives each proposed member the takes: value and write-set §6's line needs", () => {
		const frontier = [buildIssue(1)];
		const s = run({
			frontier,
			shown: frontier,
			graph: buildGraph({
				proposed: [1],
				candidates: [buildCandidate(1, ["scripts/a.js"])],
			}),
		});
		expect(s.proposed).toEqual([
			{ number: 1, takes: ["implement"], writeSet: ["scripts/a.js"] },
		]);
	});

	it("gives a proposed member its takes: value even below the --limit cut (mantahostels#3363)", () => {
		const frontier = [buildIssue(1), buildIssue(2, ["to-spec"])];
		const s = run({
			frontier,
			shown: frontier.slice(0, 1),
			graph: buildGraph({
				proposed: [1, 2],
				candidates: [
					buildCandidate(1, ["scripts/a.js"]),
					buildCandidate(2, ["scripts/b.js"]),
				],
			}),
		});
		expect(s.shown).toBe(1);
		expect(s.proposed).toEqual([
			{ number: 1, takes: ["implement"], writeSet: ["scripts/a.js"] },
			{ number: 2, takes: ["to-spec"], writeSet: ["scripts/b.js"] },
		]);
	});

	it("reports a failed reclaimable probe as unknown, never as zero", () => {
		const s = run({ reclaimable: { ok: false, error: "oracle refused" } });
		expect(s.reclaimable).toBeNull();
		expect(s.reclaimableUnknown).toBe("oracle refused");
	});
});

describe("the NOT PROPOSED lines (#4382)", () => {
	const buildRow = (
		number: number,
		reason: NotLaunchedRow["reason"],
		detail: object,
	): NotLaunchedRow => ({
		number,
		reason,
		detail,
	});

	it("prints a no-admission-slot row's slot count, or unknown where admission read none", () => {
		const out = notProposedLines([
			buildRow(3, "no admission slot", { slots: 2, freeSlots: 2 }),
			buildRow(4, "no admission slot", { slots: 1, freeSlots: null }),
		]);
		expect(out).toContain("    #3  2 slot(s), as of this run");
		expect(out).toContain("    #4  free slots unknown, as of this run");
	});

	it("caps the printed block, grouped by reason in precedence order", () => {
		const rows = [
			buildRow(99, "no admission slot", { slots: 0, freeSlots: 0 }),
			...Array.from({ length: 25 }, (_, n) =>
				buildRow(n + 1, "no command", { takes: ["human"] }),
			),
		];
		const out = notProposedLines(rows);
		expect(out[0]).toMatch(/^\nNOT PROPOSED \(26\) — /);
		expect(out.filter((l: string) => l === "  no command:")).toHaveLength(1);
		expect(
			out.filter((l: string) => /^ {4}#\d+ {2}human$/.test(l)),
		).toHaveLength(20);
		expect(out).not.toContain("  no admission slot:");
		expect(out.at(-1)).toBe("  ... and 6 more — --json carries every one.");
	});

	it("prints none where every frontier issue is in the set", () => {
		expect(notProposedLines([]).slice(1)).toEqual(["  none"]);
		expect(
			notProposedLines([buildRow(1, "no command", { takes: [] })]),
		).not.toContain("  none");
	});
});
