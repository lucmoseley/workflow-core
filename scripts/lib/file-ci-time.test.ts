// @vitest-environment node

import { describe, expect, it } from "vitest";

import {
	collect,
	judge,
	judgeSlowFiles,
	SLOW_FILE_RULE,
	SWEEPS_JUDGED,
} from "./file-ci-time.js";

type Rows = Record<string, number | null>;
const buildSweep = (run: string, rows: Rows) => ({
	run,
	rows: Object.entries(rows).map(([file, seconds]) => ({ file, seconds })),
});

const judgedOf = (sweeps: ReturnType<typeof buildSweep>[]) => {
	const v = judge(sweeps);
	if (!v.judged) throw new Error(`judged nothing over runs ${v.runs}`);
	return v;
};

describe("judge", () => {
	it("names a file whose median of three is over the limit, slowest first, and not one at it", () => {
		const v = judgedOf([
			buildSweep("3", { a: 61, b: 200, c: 60, d: 10 }),
			buildSweep("2", { a: 90, b: 70, c: 60, d: 300 }),
			buildSweep("1", { a: 10, b: 80, c: 99, d: 20 }),
		]);
		expect(v.over.map((f) => [f.file, f.medianSeconds])).toEqual([
			["b", 80],
			["a", 61],
		]);
		expect(v.over[0].readings).toEqual([
			{ run: "3", seconds: 200 },
			{ run: "2", seconds: 70 },
			{ run: "1", seconds: 80 },
		]);
	});

	it("judges a file missing from a sweep on the latest three sweeps it ran in", () => {
		const v = judgedOf([
			buildSweep("4", { a: 100, b: 1 }),
			buildSweep("3", { b: 1 }),
			buildSweep("2", { a: 100, b: 1 }),
			buildSweep("1", { a: 10, b: 1 }),
		]);
		expect(v.over).toEqual([
			{
				file: "a",
				medianSeconds: 100,
				readings: [
					{ run: "4", seconds: 100 },
					{ run: "2", seconds: 100 },
					{ run: "1", seconds: 10 },
				],
			},
		]);
		expect(v.unjudged).toEqual([]);
	});

	it("leaves a file with fewer than three readings unjudged, and an untimed row is no reading", () => {
		const v = judgedOf([
			buildSweep("3", { a: 500, b: 1 }),
			buildSweep("2", { a: null, b: 1 }),
			buildSweep("1", { b: 1 }),
		]);
		expect(v.over).toEqual([]);
		expect(v.unjudged).toEqual([
			{
				file: "a",
				readings: [{ run: "3", seconds: 500 }],
				overInARun: true,
			},
		]);
	});

	it("drops a file timed in none of the latest three sweeps", () => {
		const v = judgedOf([
			buildSweep("4", { b: 1 }),
			buildSweep("3", { b: 1 }),
			buildSweep("2", { b: 1 }),
			buildSweep("1", { gone: 500 }),
		]);
		expect(v.over).toEqual([]);
		expect(v.unjudged).toEqual([]);
	});

	it(`judges nothing with fewer than ${SWEEPS_JUDGED} sweeps`, () => {
		expect(
			judge([buildSweep("2", { a: 500 }), buildSweep("1", { a: 500 })]),
		).toEqual({
			judged: false,
			runs: ["2", "1"],
		});
	});

	it("under the slow-file rule names a file over the limit in 7 of its last 8 readings, and not one over in 6", () => {
		const sweeps = Array.from({ length: SLOW_FILE_RULE.readings }, (_, i) =>
			buildSweep(String(8 - i), {
				overInSeven: i < 1 ? 9 : 11,
				overInSix: i < 2 ? 9 : 40,
			}),
		);
		const v = judge(sweeps, 10_000, SLOW_FILE_RULE);
		expect(v.judged && v.over.map((f) => [f.file, f.medianSeconds])).toEqual([
			["overInSeven", 11],
		]);
		expect(judge(sweeps.slice(1), 10_000, SLOW_FILE_RULE).judged).toBe(false);
	});
});

describe("judgeSlowFiles", () => {
	const marksOf = (sweeps: ReturnType<typeof buildSweep>[]) => {
		const v = judgeSlowFiles(sweeps);
		return v.judged && v.over.map((f) => [f.file, f.overLimit]);
	};

	it("marks over the limit exactly the files the last three readings put there, whatever the median of eight (#8537)", () => {
		const sweeps = Array.from({ length: SLOW_FILE_RULE.readings }, (_, i) =>
			buildSweep(String(8 - i), {
				wasOver: i < 3 ? 50 : 90,
				nowOver: i < 2 ? 70 : 20,
			}),
		);
		expect(marksOf(sweeps)).toEqual([
			["wasOver", false],
			["nowOver", true],
		]);
		expect(judgedOf(sweeps).over.map((f) => f.file)).toEqual(["nowOver"]);
	});

	it("names a file over the limit on three sweeps, and none over the budget alone", () => {
		const sweeps = ["3", "2", "1"].map((run) =>
			buildSweep(run, { overLimit: 61, overBudget: 11 }),
		);
		expect(marksOf(sweeps)).toEqual([["overLimit", true]]);
		expect(judgeSlowFiles(sweeps.slice(1)).judged).toBe(false);
	});
});

describe("collect", () => {
	const reader = (sweeps: Record<string, Rows | null>) => {
		const asked: string[] = [];
		return {
			asked,
			read: (run: string) => {
				asked.push(run);
				const rows = sweeps[run];
				return rows ? buildSweep(run, rows) : null;
			},
		};
	};

	const runsOf = (c: { sweeps: { run: string }[] }) =>
		c.sweeps.map((x) => x.run);

	it("reads three sweeps and stops when no file is short", () => {
		const r = reader({
			"5": { a: 1 },
			"4": { a: 1 },
			"3": { a: 1 },
			"2": { a: 1 },
		});
		expect(runsOf(collect(["5", "4", "3", "2"], r.read))).toEqual([
			"5",
			"4",
			"3",
		]);
		expect(r.asked).toEqual(["5", "4", "3"]);
	});

	it("passes over a run with no reports, and names it", () => {
		const r = reader({
			"5": { a: 1 },
			"4": null,
			"3": { a: 1 },
			"2": { a: 1 },
		});
		const c = collect(["5", "4", "3", "2"], r.read);
		expect(runsOf(c)).toEqual(["5", "3", "2"]);
		expect(c.passedOver).toEqual(["4"]);
	});

	it("reads past two sweeps in a row missing a file to the one that holds it", () => {
		const r = reader({
			"7": { a: 1, b: 1 },
			"6": { b: 1 },
			"5": { b: 1 },
			"4": { b: 1 },
			"3": { a: 1, b: 1 },
			"2": { a: 1, b: 1 },
			"1": { a: 1, b: 1 },
		});
		const c = collect(["7", "6", "5", "4", "3", "2", "1"], r.read);
		expect(r.asked).toEqual(["7", "6", "5", "4", "3", "2"]);
		expect(judgedOf(c.sweeps).unjudged).toEqual([]);
	});

	it("stops at three sweeps where no older run can time the short file", () => {
		const r = reader({
			"4": { a: 1, b: 1 },
			"3": { b: 1 },
			"2": { b: 1 },
			"1": { a: 1, b: 1 },
		});
		collect(["4", "3", "2", "1"], r.read, {
			isTimeable: (file) => file !== "a",
		});
		expect(r.asked).toEqual(["4", "3", "2"]);
	});

	it("reads no more than 8 sweeps", () => {
		const runs = Array.from({ length: 12 }, (_, i) => String(100 - i));
		const rows: Record<string, Rows> = {};
		for (const [i, run] of runs.entries())
			rows[run] = i === 0 ? { a: 1, fresh: 1 } : { a: 1 };
		expect(collect(runs, reader(rows).read).sweeps).toHaveLength(8);
	});

	it("reads as many sweeps as the caller wants readings", () => {
		const runs = Array.from({ length: 12 }, (_, i) => String(100 - i));
		const rows = Object.fromEntries(runs.map((run) => [run, { a: 1 }]));
		const { sweeps } = collect(runs, reader(rows).read, { wanted: 6 });
		expect(sweeps).toHaveLength(6);
	});
});
