import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readTouchedTimeBound } from "./touched-time-bound.mts";

const NOW = Date.parse("2026-12-15T12:00:00Z");
const HOUR = 60 * 60 * 1000;

type Line = Record<string, unknown>;

const buildRun = (
	secondsPerFile: number,
	{
		files = 100,
		load1 = 4,
		...over
	}: Line & { files?: number; load1?: number } = {},
): Line => ({
	kind: "touched",
	suite: "vitest",
	verdict: "green",
	resolvedFiles: files,
	durationMs: secondsPerFile * files * Math.max(1, load1 / 8) * 1000,
	load1AtStart: load1,
	startedAt: new Date(NOW - HOUR).toISOString(),
	...over,
});

const ten = (secondsPerFile: number, over: Line = {}) =>
	Array.from({ length: 10 }, () => buildRun(secondsPerFile, over));

let dir: string;
let written = 0;
beforeAll(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "time-bound-"));
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const boundOf = (
	lines: Line[],
	load1: number | null,
	cores = 8,
): ReturnType<typeof readTouchedTimeBound> => {
	written += 1;
	const file = path.join(dir, `ledger-${written}.jsonl`);
	fs.writeFileSync(file, lines.map((l) => JSON.stringify(l)).join("\n"));
	return readTouchedTimeBound(dir, "vitest", {
		file,
		now: NOW,
		cores,
		load1: () => load1,
		ceiling: 840_000,
	});
};

describe("the touched run's time bound (#7864)", () => {
	it("sizes the run to 60% of the ceiling at the p90 time a file, scaled up by load over the cores", () => {
		const lines = [...ten(2).slice(1), buildRun(3)];
		expect(boundOf(lines, 4)).toEqual({
			files: 252,
			secondsPerFile: 2,
			samples: 10,
			load1: 4,
			cores: 8,
			budgetS: 504,
			ceilingS: 840,
		});
		const loaded = boundOf(lines, 24);
		expect(loaded?.secondsPerFile).toBe(6);
		expect(loaded?.files).toBe(84);
	});

	it("reads a run started under load as that much faster unloaded", () => {
		expect(boundOf(ten(2, { load1: 32 }), 8)?.secondsPerFile).toBe(2);
	});

	it("measures nothing under 10 usable runs", () => {
		expect(boundOf(ten(2).slice(1), 8)).toBeNull();
	});

	it.each([
		["another kind", { kind: "named" }],
		["another suite", { suite: "pytest" }],
		["a stalled run", { verdict: "stalled" }],
		["fewer than 21 files", { files: 20 }],
		["no start load", { load1AtStart: undefined }],
		["no duration", { durationMs: 0 }],
		[
			"a start over 7 days ago",
			{ startedAt: new Date(NOW - 8 * 24 * HOUR).toISOString() },
		],
	])("skips a run with %s", (_, over) => {
		expect(boundOf([...ten(2).slice(1), buildRun(2, over)], 8)).toBeNull();
	});

	it("ranks a run killed at the ceiling slower than any that finished, its time a file unknown", () => {
		const one = [...ten(2).slice(1), buildRun(2, { verdict: "killed" })];
		expect(boundOf(one, 8)?.files).toBe(252);
		const two = [...ten(2).slice(2), ...ten(2, { verdict: "killed" }).slice(8)];
		expect(boundOf(two, 8)?.files).toBe(1);
	});

	it("keeps at least one file however slow the measure", () => {
		expect(boundOf(ten(600), 80)?.files).toBe(1);
	});

	it("measures nothing without a load reading, cores or a ledger", () => {
		expect(boundOf(ten(2), null)).toBeNull();
		expect(boundOf(ten(2), 8, 0)).toBeNull();
		expect(
			readTouchedTimeBound(dir, "vitest", {
				file: path.join(dir, "none"),
				load1: () => 8,
			}),
		).toBeNull();
	});
});
