import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { type Cut, parseRows } from "./lapse-check.mts";
import {
	judgeDue,
	judgeRun,
	parseMeasured,
	parseUnits,
} from "./machinery-rescore.mts";

const NOW = Date.parse("2027-03-20T00:00:00Z");
const DAY = 86_400_000;
const LIMITS = { budget: 3, date: "2026-12-15" };

const buildUnit = (over: Record<string, unknown> = {}) => ({
	id: "u",
	name: "a unit",
	source: "#1",
	scoring: "catches",
	seconds: 30,
	catchesPer100: 0.12,
	severity: "low",
	rulings: [],
	verdict: "keep",
	pending: null,
	review: null,
	...over,
});

const buildFigures = (seconds: number, catches: number, tickets: number) => ({
	seconds,
	catches,
	tickets,
});

const buildLapseRow = (
	per100: number,
	{
		readings = [],
		...over
	}: {
		readings?: unknown[];
		repo?: string;
		standing?: string;
		date?: string;
	} = {},
) => ({
	repo: "workflow-core",
	standing: "own",
	date: "2027-01-01",
	window: { start: "2026-12-25", end: "2027-01-01" },
	closed: 1000,
	candidates: 0,
	escapes: 0,
	founderReaching: 0,
	per100: 0,
	budget: 3,
	cutFaults: {
		per100,
		low: 0,
		high: 9,
		byCut: [{ cut: "read", per100, logged: 9, read: 3, faults: 1 }],
	},
	strata: [],
	escapeList: [],
	readings,
	...over,
});
const buildCut = (id: string, predictedPer100: number): Cut => ({
	id,
	ticket: 1,
	cutAt: "2026-12-20T00:00:00Z",
	shadowLog: "x.jsonl",
	predictedPer100,
	restoredAt: null,
});

function runOn(
	rawUnits: Record<string, unknown>[],
	rawMeasured: Record<string, unknown>,
	over: { cuts?: Cut[]; lapse?: unknown[] } = {},
) {
	const units = parseUnits(rawUnits);
	const run = judgeRun(
		{
			units,
			limits: LIMITS,
			lapse: parseRows(over.lapse ?? [], "d"),
			cuts: over.cuts ?? [],
			measured: parseMeasured(rawMeasured, "m", units),
		},
		{ only: undefined, nowMs: NOW },
	);
	if (run === null) throw new Error("no unit judged");
	return run;
}

const judgeOne = (unit: Record<string, unknown>, measured?: unknown) => {
	const run = runOn([unit], measured === undefined ? {} : { u: measured });
	return { ...run.row.verdicts[0], unmeasured: run.unmeasured };
};

describe("the registry", () => {
	it("parses the committed registry, every unit once", () => {
		const units = parseUnits(
			JSON.parse(
				fs.readFileSync(
					path.join(__dirname, "../../docs/data/machinery-units.json"),
					"utf8",
				),
			),
		);
		expect(units.length).toBeGreaterThan(10);
	});

	it("refuses a unit registered twice and an unknown scoring", () => {
		expect(() => parseUnits([buildUnit(), buildUnit()])).toThrow(
			"u is registered twice",
		);
		expect(() => parseUnits([buildUnit({ scoring: "vibes" })])).toThrow(
			"scoring is not one of",
		);
	});

	it("refuses a measured entry for no unit, and a verdict with no why", () => {
		const units = parseUnits([buildUnit()]);
		expect(() =>
			parseMeasured({ x: buildFigures(1, 1, 1) }, "m", units),
		).toThrow("x is no registered unit");
		expect(() => parseMeasured({ u: { verdict: "keep" } }, "m", units)).toThrow(
			"a verdict needs its why",
		);
	});

	it("refuses a judged cut on a severe unit, and one with no predicted rate", () => {
		expect(() =>
			parseMeasured(
				{ u: { verdict: "cut", why: "w", predictedPer100: 0.1 } },
				"m",
				parseUnits([buildUnit({ severity: "high" })]),
			),
		).toThrow("cut on a unit the severity rule keeps");
		expect(() =>
			parseMeasured(
				{ u: { verdict: "cut", why: "w" } },
				"m",
				parseUnits([buildUnit()]),
			),
		).toThrow("a cut needs its predictedPer100");
	});
});

describe("the verdict rule", () => {
	it("carries the ruled verdict for a unit not re-measured, and marks it", () => {
		expect(judgeOne(buildUnit({ verdict: "rebuild" }))).toMatchObject({
			verdict: "rebuild",
			route: "none",
			unmeasured: ["u"],
		});
	});

	it("cuts a unit whose seconds exceed its expected loss and that caught nothing, floored at 3/N", () => {
		const j = judgeOne(
			buildUnit({ catchesPer100: null }),
			buildFigures(30, 0, 2500),
		);
		expect(j).toMatchObject({
			verdict: "cut",
			route: "delegated",
			predictedPer100: 0.1,
		});
		expect(j.basis).toContain("expected loss of 3.17 s");
	});

	it("demotes rather than cuts a unit that still catches", () => {
		expect(
			judgeOne(buildUnit({ catchesPer100: null }), buildFigures(30, 2, 2500))
				.verdict,
		).toBe("demote");
	});

	it("keeps a unit under the 16 s keep line whatever it catches", () => {
		expect(
			judgeOne(buildUnit({ catchesPer100: null }), buildFigures(10, 0, 2500))
				.verdict,
		).toBe("keep");
	});

	it("never cuts a unit enforcing a binding ruling: rebuild, as a round", () => {
		expect(
			judgeOne(
				buildUnit({ catchesPer100: null, rulings: ["R1"] }),
				buildFigures(30, 0, 2500),
			),
		).toMatchObject({ verdict: "rebuild", route: "round" });
	});

	it("carries the ruled verdict where the stated figures gave the same reading", () => {
		const j = judgeOne(
			buildUnit({
				seconds: 400,
				catchesPer100: 20,
				rulings: ["R1"],
				verdict: "keep",
			}),
			buildFigures(400, 50, 250),
		);
		expect(j).toMatchObject({ verdict: "keep", route: "none" });
		expect(j.basis).toContain("#1 ruled keep on this same reading");
	});

	it("puts back a cut unit whose fresh figures no longer warrant the cut", () => {
		expect(
			judgeOne(buildUnit({ verdict: "cut" }), buildFigures(30, 10, 250)),
		).toMatchObject({ verdict: "restore", route: "delegated" });
	});

	it("reports a pending unit without judging it", () => {
		expect(judgeOne(buildUnit({ pending: 9 }))).toMatchObject({
			verdict: "pending",
			unmeasured: [],
		});
	});
});

describe("the sunset", () => {
	const review = { date: "2027-03-15", successCatches: 2 };

	it("removes a new unit that failed its success test", () => {
		expect(
			judgeOne(buildUnit({ review }), buildFigures(5, 1, 2500)),
		).toMatchObject({ verdict: "remove", route: "delegated" });
	});

	it("renews one whose measured catches meet it, over a carried keep", () => {
		expect(
			judgeOne(buildUnit({ seconds: 5, review }), buildFigures(5, 2, 2500))
				.verdict,
		).toBe("renew");
	});

	it("sends a severe unit to the verdict rule instead", () => {
		expect(
			judgeOne(
				buildUnit({ catchesPer100: null, review, severity: "high" }),
				buildFigures(5, 1, 2500),
			).verdict,
		).toBe("keep");
	});

	it("refuses to judge a unit past its review date with no figures", () => {
		expect(() => judgeOne(buildUnit({ review }))).toThrow(
			"measure its seconds, catches and tickets",
		);
	});
});

describe("the loss budget", () => {
	const twoCuts = [
		buildUnit({ id: "small", seconds: 40, catchesPer100: null }),
		buildUnit({ id: "big", seconds: 90, catchesPer100: null }),
	];
	const measured = {
		small: buildFigures(40, 0, 240),
		big: buildFigures(90, 0, 160),
	};

	it("enacts the largest saving first and holds what the budget cannot carry", () => {
		const run = runOn(twoCuts, measured, {
			cuts: [buildCut("new", 1)],
		});
		expect(run.row.verdicts.map((v) => v.verdict)).toEqual(["held", "cut"]);
		expect(run.text).toContain(
			"Loss budget left after this run's delegated cuts: 0.5 per 100",
		);
	});

	it("takes the allowance left from what the cuts are read to let through, and the prediction only of a cut not read yet", () => {
		const run = runOn(twoCuts, measured, {
			cuts: [buildCut("read", 2.9), buildCut("new", 0.2)],
			lapse: [
				buildLapseRow(2, {
					repo: "pool",
					standing: "pool",
					date: "2026-12-25",
				}),
				buildLapseRow(0.5),
			],
		});
		expect(run.text).toContain(
			"delegated cuts: 0.3 per 100 (the cuts let through an estimated 0.5, and those no commit was read for are predicted to let through 0.2)",
		);
	});

	it("charges nothing for a cut put back since the newest row", () => {
		const run = runOn(twoCuts, measured, {
			cuts: [{ ...buildCut("read", 1), restoredAt: "2027-01-02T00:00:00Z" }],
			lapse: [buildLapseRow(4.3)],
		});
		expect(run.text).toContain("the cuts let through an estimated 0,");
	});

	it("holds every cut while any repo is over the allowance", () => {
		const run = runOn(twoCuts, measured, {
			lapse: [
				buildLapseRow(0),
				buildLapseRow(3.5, {
					repo: "pool",
					standing: "pool",
					readings: [{ kind: "over-budget", cut: null, act: "x" }],
				}),
				buildLapseRow(9, { repo: "a", standing: "pooled" }),
			],
		});
		expect(run.row.verdicts.map((v) => v.verdict)).toEqual(["held", "held"]);
		expect(run.row.verdicts[0]?.basis).toContain(
			"would add to the 3.5 the cuts already let through, over the 3 allowed",
		);
	});
});

describe("the quarter's budget", () => {
	const unit = [buildUnit({ seconds: 5 })];
	const quick = { u: buildFigures(5, 0, 100) };

	it("tightens where no weekly row gave a reading", () => {
		const run = runOn(unit, quick, {
			lapse: [buildLapseRow(1), buildLapseRow(0)],
		});
		expect(run.row).toMatchObject({ budget: 2 });
	});

	it("keeps after a reading in any repo", () => {
		const readings = [{ kind: "over-budget", cut: "c", act: "x" }];
		const run = runOn(unit, quick, {
			lapse: [buildLapseRow(1), buildLapseRow(4, { repo: "a", readings })],
		});
		expect(run.row).toMatchObject({ budget: 3 });
	});

	it("carries where the quarter has no row", () => {
		expect(runOn(unit, quick).row).toMatchObject({ budget: 3 });
	});
});

describe("the quarterly due issue", () => {
	const seed = "2026-12-15";
	const none = () => null;

	it("falls due 91 days after the seed where none was filed", () => {
		expect(judgeDue(none, seed, Date.parse(seed) + 90 * DAY)).toMatchObject({
			due: false,
			next: "2027-03-16",
		});
		expect(judgeDue(none, seed, Date.parse(seed) + 91 * DAY).due).toBe(true);
	});

	it("counts from the last close, else from the open one's filing", () => {
		const closed = {
			number: 4,
			closedAt: "2027-03-20T00:00:00Z",
			createdAt: "",
		};
		expect(
			judgeDue((s) => (s === "closed" ? closed : null), seed, NOW + DAY).due,
		).toBe(false);
		const open = {
			number: 5,
			closedAt: null,
			createdAt: "2027-03-16T00:00:00Z",
		};
		expect(judgeDue((s) => (s === "open" ? open : null), seed, NOW).due).toBe(
			false,
		);
	});
});
