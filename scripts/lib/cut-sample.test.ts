import { describe, expect, it } from "vitest";
import {
	drawSample,
	estimateCutFaults,
	judgeDraws,
	type LoggedCommit,
	type Population,
	parseLoggedCommits,
	parseReadsByCut,
	type Stratum,
} from "./cut-sample.mts";

const START = "2026-12-01T00:00:00.000Z";
const END = "2026-12-08T00:00:00.000Z";
const buildCommits = (n: number): LoggedCommit[] =>
	Array.from({ length: n }, (_, i) => ({ sha: `s${i}`, atMs: 0, skipped: {} }));
const buildPopulation = (
	cut: string,
	n: number,
	judgedOver: number,
): Population => ({
	repo: "r",
	cut,
	start: START,
	end: END,
	commits: buildCommits(n),
	judgedOver,
});
const sizesOf = (populations: Population[], size: number) =>
	drawSample(populations, size).map((d) => d.drawn.length);
const OK = { fault: false, outsideVisible: false, why: "", at: START };
const BAD = { ...OK, fault: true, why: "w" };

describe("the commits a shadow log holds", () => {
	it("joins a commit's rows, dates it by the first, and leaves out a row with no sha", () => {
		expect(
			parseLoggedCommits([
				{ sha: "AB", path: "b", net: 4, at: "2026-12-03T00:00:00Z" },
				{ sha: "ab", path: "a", net: 4, at: "2026-12-02T00:00:00Z" },
				{ sha: null, path: "c", at: "2026-12-02T00:00:00Z" },
			]),
		).toEqual([
			{
				sha: "ab",
				atMs: Date.parse("2026-12-02T00:00:00Z"),
				skipped: { path: ["b", "a"], net: [] },
			},
		]);
	});

	it("refuses an undated row, which no draw would reach", () => {
		expect(() => parseLoggedCommits([{ sha: "ab" }])).toThrow(
			"the row of ab has no date in at",
		);
	});
});

describe("the weekly draw (#8647)", () => {
	it("spends the reads in all, one at least on each cut that skipped a commit", () => {
		expect(
			sizesOf(
				[
					buildPopulation("big", 400, 200),
					buildPopulation("small", 3, 2600),
					buildPopulation("none", 0, 2600),
				],
				30,
			),
		).toEqual([29, 1, 0]);
	});

	it("reads more where fewer closed tickets make a fault weigh more", () => {
		expect(
			sizesOf(
				[buildPopulation("a", 100, 100), buildPopulation("b", 100, 900)],
				8,
			),
		).toEqual([6, 2]);
	});

	it("reads every commit where there are fewer than the reads allowed", () => {
		expect(sizesOf([buildPopulation("a", 4, 100)], 30)).toEqual([4]);
	});

	it("draws the same commits again for the same week, and others for another", () => {
		const draw = (end: string) =>
			drawSample(
				[{ ...buildPopulation("a", 200, 100), end }],
				10,
			)[0]?.drawn.map((c) => c.sha);
		expect(draw(END)).toEqual(draw(END));
		expect(draw(END)).not.toEqual(draw("2026-12-15T00:00:00.000Z"));
		expect(draw(END)).not.toEqual(buildCommits(10).map((c) => c.sha));
	});
});

describe("the verdicts on a draw", () => {
	it("names each commit unjudged and each judged but not drawn", () => {
		const draws = drawSample([buildPopulation("a", 2, 100)], 30);
		const got = judgeDraws(draws, { a: { s0: OK, x: OK }, b: { s1: OK } });
		expect(got.faults).toEqual([
			"b has no commit to read",
			"a s1 is not judged",
			"a x is judged but was not drawn",
		]);
		expect(got.strata).toEqual([
			{
				cut: "a",
				start: START,
				end: END,
				logged: 2,
				reads: { s0: { ...OK, at: "1970-01-01T00:00:00.000Z" } },
			},
		]);
	});

	it("refuses a fault with no why", () => {
		expect(() => parseReadsByCut({ a: { s0: { fault: true } } }, "f")).toThrow(
			"f: a s0: a fault needs its why",
		);
	});
});

describe("the faults the cuts let through (#8647)", () => {
	const buildStratum = (
		cut: string,
		logged: number,
		reads: Stratum["reads"],
	): Stratum => ({ cut, start: START, end: END, logged, reads });

	it("weights each cut's faults by the commits it skipped, with its own share", () => {
		const got = estimateCutFaults(
			[
				buildStratum("a", 40, { s0: BAD, s1: OK }),
				buildStratum("b", 10, { s0: BAD, s1: OK, s2: OK, s3: OK, s4: OK }),
			],
			{ windowStart: START, closed: 1000 },
		);
		expect(got).toMatchObject({
			per100: 2.2,
			byCut: [
				{ cut: "a", per100: 2, logged: 40, read: 2, faults: 1 },
				{ cut: "b", per100: 0.2, logged: 10, read: 5, faults: 1 },
			],
		});
	});

	it("gives a clean sample the rule-of-three style upper bound, never a bare zero", () => {
		const reads = Object.fromEntries(
			Array.from({ length: 10 }, (_, i) => [`s${i}`, OK]),
		);
		expect(
			estimateCutFaults([buildStratum("a", 100, reads)], {
				windowStart: START,
				closed: 1000,
			}),
		).toMatchObject({ per100: 0, low: 0, high: 3.69 });
	});

	it("counts a fault whole until its commit leaves the window, then not at all", () => {
		const strata = [
			buildStratum("a", 20, {
				s0: { ...BAD, at: "2026-12-06T12:00:00.000Z" },
				s1: OK,
			}),
		];
		const rateFrom = (windowStart: string) =>
			estimateCutFaults(strata, { windowStart, closed: 1000 })?.per100;
		expect(rateFrom("2026-12-06T00:00:00.000Z")).toBe(1);
		expect(rateFrom("2026-12-07T00:00:00.000Z")).toBe(0);
	});

	it("reads nothing where no ticket closed", () => {
		expect(estimateCutFaults([], { windowStart: START, closed: 0 })).toBeNull();
	});
});
