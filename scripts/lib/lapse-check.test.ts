import { describe, expect, it } from "vitest";
import {
	buildMorningLine,
	buildRow,
	type ClosedIssue,
	type Cut,
	filterCandidates,
	mergeVerdicts,
	newestRow,
	parseCuts,
	type Verdict,
	windowOf,
} from "./lapse-check.mts";

const NOW = Date.parse("2026-12-15T09:00:00Z");
const DAY = 86_400_000;
const buildIssue = (
	number: number,
	title: string,
	body = "",
	comments: string[] = [],
): ClosedIssue => ({
	number,
	title,
	body,
	closedAt: "2026-12-10T00:00:00Z",
	comments,
});
const buildCut = (over: Partial<Cut> = {}): Cut => ({
	id: "notify",
	ticket: 8053,
	cutAt: "2026-11-01T00:00:00Z",
	shadowLog: "log.jsonl",
	predictedPer100: 0.1,
	restoredAt: null,
	...over,
});
const buildVerdict = (
	isEscape: boolean,
	over: Partial<Verdict> = {},
): Verdict => ({
	escape: isEscape,
	founderReaching: false,
	outsideVisible: false,
	...over,
});
type Candidate = ReturnType<typeof filterCandidates>[number];
const buildCand = (number: number, causedBy: string[] = []): Candidate => ({
	number,
	title: `t${number}`,
	closedAt: "2026-12-10T00:00:00Z",
	signals: ["caused-by"],
	causedBy,
});
const closedOn = (n: number, at = "2026-12-10T00:00:00Z") =>
	Array.from({ length: n }, () => at);
const WINDOW = windowOf(NOW);
const SHADOW = new Map([["notify", ["abc1234ffff"]]]);

describe("the window a reading covers", () => {
	it("is the 28 whole UTC days before now", () => {
		expect(WINDOW.start).toBe("2026-11-17T00:00:00.000Z");
		expect(WINDOW.end).toBe("2026-12-15T00:00:00.000Z");
		expect(WINDOW.days).toHaveLength(28);
		expect(WINDOW.days[0]).toBe("2026-11-17");
		expect(WINDOW.days.at(-1)).toBe("2026-12-14");
	});
});

describe("which closed tickets the escape filter lists (#7947)", () => {
	it("keeps a cause line, red main and fault wording, and drops the four exclusions", () => {
		const got = filterCandidates([
			buildIssue(1, "Fix X", "**Caused by:** abc1234"),
			buildIssue(2, "Red main: test y fails"),
			buildIssue(3, "Hook z broke since 0123abcd"),
			buildIssue(4, "Ordinary work"),
			buildIssue(5, "Re-measure the census rows", "**Caused by:** abc1234"),
			buildIssue(6, "Unwind abc1234: it did not stop q", "regression"),
			buildIssue(7, "Fix queue/x, dropped by the queue lander", "red on main"),
			buildIssue(8, "Fix the #12 review findings", "regression"),
			buildIssue(9, "The scheduled sweep failed on main today"),
		]);
		expect(got.map((c) => [c.number, c.signals])).toEqual([
			[1, ["caused-by"]],
			[2, ["red-main"]],
			[3, ["wording"]],
			[9, ["red-main"]],
		]);
		expect(got[0]?.causedBy).toEqual(["abc1234"]);
	});

	it("keeps a census ticket that is a fault, not a re-measure", () => {
		expect(
			filterCandidates([
				buildIssue(1, "Census check crashes on an empty repo since 1234abcd"),
				buildIssue(2, "Census check writes no rows", "**Caused by:** abc1234"),
				buildIssue(3, "Re-anchor the census rows", "**Caused by:** abc1234"),
			]).map((c) => c.number),
		).toEqual([1, 2]);
	});

	it("reads a cause line from a comment", () => {
		const [got] = filterCandidates([
			buildIssue(9, "Fix Y", "", ["triage\n**Caused by:** deadbeef"]),
		]);
		expect(got?.causedBy).toEqual(["deadbeef"]);
	});
});

describe("a week's verdicts over last week's", () => {
	it("carries last week's, lets this week's win, and names gaps and strays", () => {
		const got = mergeVerdicts(
			[buildCand(1), buildCand(2), buildCand(4)],
			{
				"1": buildVerdict(false),
				"2": buildVerdict(false),
				"9": buildVerdict(true),
			},
			{ "2": buildVerdict(true), "3": buildVerdict(true) },
		);
		expect(got.verdicts).toEqual({
			"1": buildVerdict(false),
			"2": buildVerdict(true),
		});
		expect(got.faults).toEqual([
			"#4 is not classified",
			"#3 is classified but is no candidate",
		]);
	});
});

const LIMITS = { baseline: 1.3, budget: 3 };

describe("the weekly row and its put-back readings", () => {
	it("counts escapes per 100 and traces one to its cut by sha prefix", () => {
		const row = buildRow({
			nowMs: NOW,
			window: WINDOW,
			closedAts: closedOn(200),
			candidates: [buildCand(1, ["abc1234"]), buildCand(2), buildCand(3)],
			verdicts: {
				"1": buildVerdict(true, { founderReaching: true }),
				"2": buildVerdict(true),
				"3": buildVerdict(false),
			},
			cuts: [buildCut({ predictedPer100: 1 })],
			shadow: SHADOW,
			untraced: new Map(),
			limits: LIMITS,
		});
		expect(row.per100).toBe(1);
		expect(row.founderReaching).toBe(1);
		expect(row.escapeList.map((e) => e.cuts)).toEqual([["notify"], []]);
		expect(row.readings).toEqual([]);
	});

	it("puts the most recent active cut back over budget", () => {
		const candidates = [1, 2, 3, 4, 5].map((n) => buildCand(n));
		const row = buildRow({
			nowMs: NOW,
			window: WINDOW,
			closedAts: closedOn(100),
			candidates,
			verdicts: Object.fromEntries(
				candidates.map((c) => [String(c.number), buildVerdict(true)]),
			),
			cuts: [
				buildCut({ id: "old", cutAt: "2026-11-01T00:00:00Z" }),
				buildCut({ id: "new", cutAt: "2026-12-05T00:00:00Z" }),
				buildCut({
					id: "gone",
					cutAt: "2026-12-10T00:00:00Z",
					restoredAt: "2026-12-12T00:00:00Z",
				}),
			],
			shadow: new Map(),
			untraced: new Map(),
			limits: LIMITS,
		});
		expect(row.readings).toEqual([
			expect.objectContaining({ kind: "over-budget", cut: "new" }),
		]);
	});

	it("puts a cut back at once for an outside-visible escape, and re-scores past twice its rate", () => {
		const row = buildRow({
			nowMs: NOW,
			window: WINDOW,
			closedAts: closedOn(100),
			candidates: [buildCand(1, ["abc1234"])],
			verdicts: { "1": buildVerdict(true, { outsideVisible: true }) },
			cuts: [buildCut({ predictedPer100: 0.4 })],
			shadow: SHADOW,
			untraced: new Map(),
			limits: LIMITS,
		});
		expect(row.readings.map((r) => [r.kind, r.cut])).toEqual([
			["severe", "notify"],
			["rescore", "notify"],
		]);
	});

	it("reads a cut whose shadow log is untraced as untraced, never as clean (#8144)", () => {
		const row = buildRow({
			nowMs: NOW,
			window: WINDOW,
			closedAts: closedOn(100),
			candidates: [buildCand(1, ["abc1234"])],
			verdicts: { "1": buildVerdict(true, { outsideVisible: true }) },
			cuts: [buildCut({ predictedPer100: 0.4 })],
			shadow: new Map(),
			untraced: new Map([["notify", "state directory /x is not here"]]),
			limits: LIMITS,
		});
		expect(row.readings).toEqual([
			{
				kind: "untraced",
				cut: "notify",
				act: "trace notify (#8053) where its shadow log reads: state directory /x is not here",
			},
		]);
	});

	it("rates a cut made inside the window over the tickets closed since it", () => {
		const row = buildRow({
			nowMs: NOW,
			window: WINDOW,
			closedAts: [
				...closedOn(2300, "2026-12-01T00:00:00Z"),
				...closedOn(300, "2026-12-13T00:00:00Z"),
			],
			candidates: [buildCand(1, ["abc1234"])],
			verdicts: { "1": buildVerdict(true) },
			cuts: [buildCut({ cutAt: "2026-12-12T00:00:00Z" })],
			shadow: SHADOW,
			untraced: new Map(),
			limits: LIMITS,
		});
		expect(row.readings.map((r) => r.kind)).toEqual(["rescore"]);
	});
});

describe("a row read back from the dataset", () => {
	it("refuses a row of the wrong shape, naming the field", () => {
		expect(() => newestRow([{ date: 1 }], "rows")).toThrow(
			"field date is not a string",
		);
	});

	it("refuses a reading of no known kind", () => {
		const row = buildRow({
			nowMs: NOW,
			window: WINDOW,
			closedAts: [],
			candidates: [],
			verdicts: {},
			cuts: [],
			shadow: new Map(),
			untraced: new Map(),
			limits: LIMITS,
		});
		expect(() =>
			newestRow([{ ...row, readings: [{ kind: "later", act: "" }] }], "rows"),
		).toThrow("reading kind later is unknown");
	});
});

describe("the cuts registry", () => {
	it("refuses a cut whose cutAt is no date, which would mute its re-score", () => {
		expect(() => parseCuts([{ ...buildCut(), cutAt: "soon" }])).toThrow(
			"notify: cutAt is not a date",
		);
	});
});

describe("the morning review's escapes line", () => {
	const row = buildRow({
		nowMs: NOW,
		window: WINDOW,
		closedAts: closedOn(300),
		candidates: [buildCand(1)],
		verdicts: { "1": buildVerdict(true, { founderReaching: true }) },
		cuts: [],
		shadow: new Map(),
		untraced: new Map(),
		limits: LIMITS,
	});

	it("gives the rate against baseline and budget, the founder-reaching count, and a stale row's age", () => {
		expect(newestRow([JSON.parse(JSON.stringify(row))], "row")).toEqual(row);
		expect(buildMorningLine(row, NOW + 9 * DAY)).toBe(
			"0.33 escapes per 100 closed tickets over the 28 days to 2026-12-15 (1 in 300), against the 1.3 baseline and the 4.3 budget; 1 reached you. The weekly row is 9 days old.",
		);
	});

	it("leaves the readings to retro-sweep's delegated decisions (R7738-615)", () => {
		const line = buildMorningLine(
			{ ...row, readings: [{ kind: "severe", cut: "notify", act: "x" }] },
			NOW,
		);
		expect(line).toMatch(/1 reached you\.$/);
	});
});
