import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	applyBudget,
	type Judged,
	judgeDue,
	judgeUnit,
	parseLapseRows,
	parseMeasured,
	parseUnits,
	resetLimits,
	type Unit,
} from "./machinery-rescore.mts";

const NOW = Date.parse("2027-03-20T00:00:00Z");
const DAY = 86_400_000;

const buildUnit = (over: Partial<Unit> = {}): Unit => ({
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

const buildFigures = (seconds: number, catches: number, tickets: number) =>
	({ kind: "figures", seconds, catches, tickets }) as const;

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
		expect(() => parseUnits([{ ...buildUnit(), scoring: "vibes" }])).toThrow(
			"scoring is not one of",
		);
	});

	it("refuses a measured entry for no unit, and a verdict with no why", () => {
		const units = [buildUnit()];
		expect(() =>
			parseMeasured({ x: buildFigures(1, 1, 1) }, "m", units),
		).toThrow("x is no registered unit");
		expect(() => parseMeasured({ u: { verdict: "keep" } }, "m", units)).toThrow(
			"a verdict needs its why",
		);
	});
});

describe("the verdict rule", () => {
	it("carries the ruled verdict for a unit not re-measured, and marks it", () => {
		const j = judgeUnit(buildUnit({ verdict: "rebuild" }), undefined, NOW);
		expect(j).toMatchObject({
			verdict: "rebuild",
			route: "none",
			measured: false,
		});
	});

	it("cuts a unit whose T exceeds its expected loss and that caught nothing, floored at 3/N", () => {
		const j = judgeUnit(
			buildUnit({ catchesPer100: null }),
			buildFigures(30, 0, 2500),
			NOW,
		);
		expect(j).toMatchObject({ verdict: "cut", route: "delegated" });
		expect(j.basis).toContain("expected loss of 3.17 s");
		expect(j.predictedPer100).toBe(0.1);
	});

	it("demotes rather than cuts a unit that still catches", () => {
		const j = judgeUnit(
			buildUnit({ catchesPer100: null }),
			buildFigures(30, 2, 2500),
			NOW,
		);
		expect(j.verdict).toBe("demote");
	});

	it("keeps a unit under the 16 s keep line whatever it catches", () => {
		const j = judgeUnit(
			buildUnit({ catchesPer100: null }),
			buildFigures(10, 0, 2500),
			NOW,
		);
		expect(j.verdict).toBe("keep");
	});

	it("never cuts a unit enforcing a binding ruling: rebuild, as a round", () => {
		const j = judgeUnit(
			buildUnit({ catchesPer100: null, rulings: ["R1"] }),
			buildFigures(30, 0, 2500),
			NOW,
		);
		expect(j).toMatchObject({ verdict: "rebuild", route: "round" });
	});

	it("carries the ruled verdict where the stated figures gave the same reading", () => {
		const j = judgeUnit(
			buildUnit({
				seconds: 400,
				catchesPer100: 20,
				rulings: ["R1"],
				verdict: "keep",
			}),
			buildFigures(400, 50, 250),
			NOW,
		);
		expect(j).toMatchObject({ verdict: "keep", route: "none" });
		expect(j.basis).toContain("#1 ruled keep on this same reading");
	});

	it("puts back a cut unit whose fresh figures no longer warrant the cut", () => {
		const j = judgeUnit(
			buildUnit({ verdict: "cut" }),
			buildFigures(30, 10, 250),
			NOW,
		);
		expect(j).toMatchObject({ verdict: "restore", route: "delegated" });
	});

	it("refuses a judged cut on a severe unit, and one with no predicted rate", () => {
		expect(() =>
			parseMeasured(
				{ u: { verdict: "cut", why: "w", predictedPer100: 0.1 } },
				"m",
				[buildUnit({ severity: "high" })],
			),
		).toThrow("cut on a unit the severity rule keeps");
		expect(() =>
			parseMeasured({ u: { verdict: "cut", why: "w" } }, "m", [buildUnit()]),
		).toThrow("a cut needs its predictedPer100");
	});

	it("reports a pending unit without judging it", () => {
		const j = judgeUnit(buildUnit({ pending: 9 }), undefined, NOW);
		expect(j).toMatchObject({ verdict: "pending", measured: true });
	});
});

describe("the sunset", () => {
	const review = { date: "2027-03-15", successCatches: 2 };

	it("removes a new unit that failed its success test", () => {
		const j = judgeUnit(buildUnit({ review }), buildFigures(5, 1, 2500), NOW);
		expect(j).toMatchObject({ verdict: "remove", route: "delegated" });
	});

	it("renews one whose measured catches meet it, over a carried keep", () => {
		const j = judgeUnit(
			buildUnit({ seconds: 5, review }),
			buildFigures(5, 2, 2500),
			NOW,
		);
		expect(j.verdict).toBe("renew");
	});

	it("sends a severe unit to the verdict rule instead", () => {
		const j = judgeUnit(
			buildUnit({ catchesPer100: null, review, severity: "high" }),
			buildFigures(5, 1, 2500),
			NOW,
		);
		expect(j.verdict).toBe("keep");
	});

	it("refuses to judge a unit past its review date with no figures", () => {
		expect(() => judgeUnit(buildUnit({ review }), undefined, NOW)).toThrow(
			"measure its seconds, catches and tickets",
		);
	});
});

describe("the loss budget", () => {
	const buildCut = (unit: string, seconds: number, p: number): Judged => ({
		unit,
		verdict: "cut",
		route: "delegated",
		basis: "b",
		seconds,
		predictedPer100: p,
		measured: true,
	});
	const limits = { baseline: 1.3, budget: 3 };

	it("enacts the largest saving first and holds what the budget cannot carry", () => {
		const { judged, headroom } = applyBudget(
			[buildCut("small", 20, 1), buildCut("big", 90, 1.5)],
			1,
			limits,
			1.2,
		);
		expect(judged.map((j) => j.verdict)).toEqual(["held", "cut"]);
		expect(headroom).toBe(0.5);
	});

	it("holds every cut while the rate is over the ceiling", () => {
		const { judged } = applyBudget([buildCut("a", 90, 0.1)], 0, limits, 5);
		expect(judged[0]?.verdict).toBe("held");
	});
});

describe("the quarter's baseline and budget", () => {
	const buildRow = (
		escapes: number,
		traced: number,
		readings: unknown[] = [],
	) => ({
		date: "2027-01-01",
		window: { start: "2026-12-25", end: "2027-01-01" },
		closed: 1000,
		candidates: escapes,
		escapes,
		founderReaching: 0,
		per100: escapes / 10,
		baseline: 1.3,
		budget: 3,
		escapeList: Array.from({ length: escapes }, (_, i) => ({
			issue: i + 1,
			cuts: i < traced ? ["c"] : [],
		})),
		readings,
	});

	it("re-sets the baseline to the mean untraced rate and tightens a quiet budget", () => {
		const next = resetLimits(
			{ baseline: 1.3, budget: 3 },
			parseLapseRows([buildRow(12, 2), buildRow(10, 0)], "d"),
		);
		expect(next).toMatchObject({ baseline: 1, budget: 2 });
	});

	it("keeps the budget after a reading, and never tightens below 1", () => {
		const rows = parseLapseRows(
			[buildRow(10, 0, [{ kind: "rescore", cut: "c", act: "x" }])],
			"d",
		);
		expect(resetLimits({ baseline: 1.3, budget: 3 }, rows).budget).toBe(3);
		expect(
			resetLimits(
				{ baseline: 1, budget: 1 },
				parseLapseRows([buildRow(1, 0)], "d"),
			).budget,
		).toBe(1);
	});

	it("carries both where the quarter has no row", () => {
		expect(resetLimits({ baseline: 1.3, budget: 3 }, [])).toMatchObject({
			baseline: 1.3,
			budget: 3,
		});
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
