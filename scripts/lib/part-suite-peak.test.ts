import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readPartSuitePeak } from "./part-suite-ledger.js";
import {
	bucketOf,
	partKindOfRoute,
	partSuitePeak as peakOfSamples,
	sampleOf,
} from "./part-suite-peak.js";

const MIN_SAMPLES = 30;

const NOW = Date.parse("2026-11-17T12:00:00Z");
const HOUR = 60 * 60 * 1000;

type Line = Record<string, unknown>;

const line = (
	over: Partial<Line> & { sum?: number; wrapper?: number } = {},
): Line => {
	const { sum = 400, wrapper = 200, ...rest } = over;
	return {
		kind: "named",
		wholeSlot: false,
		resolvedFiles: 1,
		startedAt: new Date(NOW - HOUR).toISOString(),
		memory: { peaksMiB: { sum, wrapper } },
		...rest,
	};
};

const lines = (n: number, over: Partial<Line> & { wrapper?: number } = {}) =>
	Array.from({ length: n }, (_, i) => line({ sum: i + 1, ...over }));

const partSuitePeak = (
	rows: Line[],
	run: Parameters<typeof peakOfSamples>[1],
) =>
	peakOfSamples(
		rows.flatMap((row) => sampleOf(row) ?? []),
		run,
	);

describe("bucketOf", () => {
	it.each([
		[1, "1"],
		[2, "2-4"],
		[4, "2-4"],
		[5, "5-20"],
		[20, "5-20"],
		[21, "21-120"],
		[120, "21-120"],
		[121, ">120"],
		[5000, ">120"],
	])("puts %i files in %s", (files, bucket) => {
		expect(bucketOf(files)).toBe(bucket);
	});

	it.each([0, 1.5, Number.NaN])("puts %s files in none", (files) => {
		expect(bucketOf(files)).toBeNull();
	});
});

describe("partSuitePeak", () => {
	const named1 = { kind: "named", files: 1, now: NOW } as const;

	it("is the nearest-rank p99 of the bucket's peaks where that tops its last 200", () => {
		const newestSmallest = lines(300).reverse();
		expect(partSuitePeak(newestSmallest, named1)).toEqual({
			kind: "named",
			sizedBy: "named",
			p99Mb: 297,
			samples: 300,
			bucket: "1",
			perFileMb: 0,
		});
	});

	it("follows a step up to the highest of its last 200 runs, until 200 more pass (#7333)", () => {
		const before = lines(1000, { sum: 1000 });
		const stepped = [...before, line({ sum: 1500 })];
		expect(partSuitePeak(stepped, named1)?.p99Mb).toBe(1500);
		const passed = [...stepped, ...lines(200, { sum: 1000 })];
		expect(partSuitePeak(passed, named1)?.p99Mb).toBe(1000);
	});

	const fiveAndTen = (five: number, ten: number) => [
		...lines(15, { resolvedFiles: 5, sum: five }),
		...lines(15, { resolvedFiles: 10, sum: ten }),
	];

	it("raises each run by the bucket's fitted MB per file for every file the charged run has over it (#7518)", () => {
		const named15 = { kind: "named", files: 15, now: NOW } as const;
		expect(partSuitePeak(fiveAndTen(1000, 1500), named15)).toMatchObject({
			p99Mb: 2000,
			perFileMb: 100,
		});
	});

	it("never charges a smaller run less than a larger run's peak (#7518)", () => {
		const named5 = { kind: "named", files: 5, now: NOW } as const;
		expect(partSuitePeak(fiveAndTen(1000, 1500), named5)?.p99Mb).toBe(1500);
	});

	it("floors a falling slope at none (#7518)", () => {
		const named15 = { kind: "named", files: 15, now: NOW } as const;
		expect(partSuitePeak(fiveAndTen(1500, 1000), named15)).toMatchObject({
			p99Mb: 1500,
			perFileMb: 0,
		});
	});

	it("is none under the minimum sample count", () => {
		expect(partSuitePeak(lines(MIN_SAMPLES - 1), named1)).toBeNull();
	});

	it("sizes each kind from its own runs where both have enough", () => {
		const mixed = [...lines(30), ...lines(30, { kind: "touched", sum: 9000 })];
		expect(partSuitePeak(mixed, named1)?.p99Mb).toBe(30);
		expect(
			partSuitePeak(mixed, { kind: "touched", files: 1, now: NOW })?.p99Mb,
		).toBe(9000);
	});

	const touched1 = { kind: "touched", files: 1, now: NOW } as const;

	const touchedElsewhere = (wrapper = 200) =>
		lines(30, { kind: "touched", resolvedFiles: 40, wrapper });

	it("borrows the sibling kind's p99 where its own kind is thin, naming the lender (#5994)", () => {
		expect(
			partSuitePeak([...lines(30), ...touchedElsewhere()], touched1),
		).toEqual({
			kind: "touched",
			sizedBy: "named",
			p99Mb: 30,
			samples: 30,
			bucket: "1",
			perFileMb: 0,
			wrapperGapMb: 0,
		});
	});

	it("adds what its own kind's wrapper peaks above the lender's, never less (#5994)", () => {
		const heavier = [...lines(30), ...touchedElsewhere(380)];
		expect(partSuitePeak(heavier, touched1)).toMatchObject({
			p99Mb: 30 + 180,
			wrapperGapMb: 180,
		});
		const lighter = [...lines(30), ...touchedElsewhere(50)];
		expect(partSuitePeak(lighter, touched1)).toMatchObject({
			p99Mb: 30,
			wrapperGapMb: 0,
		});
	});

	it("borrows nothing while either kind's wrapper peaks are too few to compare (#5994)", () => {
		expect(partSuitePeak(lines(30), touched1)).toBeNull();
		const unmeasured = lines(30, { kind: "touched", resolvedFiles: 40 }).map(
			(l) => ({ ...l, memory: { peaksMiB: { sum: 1 } } }),
		);
		expect(partSuitePeak([...lines(30), ...unmeasured], touched1)).toBeNull();
		const unmeasuredLender = lines(30).map((l) => ({
			...l,
			memory: { peaksMiB: { sum: 1 } },
		}));
		expect(
			partSuitePeak([...unmeasuredLender, ...touchedElsewhere()], touched1),
		).toBeNull();
	});

	it("keeps its own thin p99 where that is the larger (#5994)", () => {
		const heavy = lines(3, { kind: "touched", sum: 900 });
		expect(
			partSuitePeak([...lines(30), ...touchedElsewhere(), ...heavy], touched1),
		).toEqual({
			kind: "touched",
			sizedBy: "touched",
			p99Mb: 900,
			samples: 3,
			bucket: "1",
			perFileMb: 0,
		});
		const light = [
			...touchedElsewhere(),
			...lines(3, { kind: "touched", sum: 10 }),
		];
		expect(partSuitePeak([...lines(30), ...light], touched1)?.sizedBy).toBe(
			"named",
		);
	});

	it("is none where neither kind has enough (#5994)", () => {
		const both = [...lines(29), ...lines(29, { kind: "touched" })];
		expect(partSuitePeak(both, named1)).toBeNull();
		expect(partSuitePeak(both, touched1)).toBeNull();
	});

	it("sizes a run past 120 files from the >120 bucket (#5994)", () => {
		const big = lines(30, { resolvedFiles: 200, sum: 2600 });
		expect(
			partSuitePeak([...lines(30, { resolvedFiles: 120 }), ...big], {
				...named1,
				files: 121,
			}),
		).toMatchObject({ bucket: ">120", p99Mb: 2600 });
	});

	it("reads only the run's own bucket", () => {
		const both = [...lines(30), ...lines(30, { resolvedFiles: 4, sum: 777 })];
		expect(partSuitePeak(both, { ...named1, files: 2 })?.p99Mb).toBe(777);
		expect(partSuitePeak(both, { ...named1, files: 5 })).toBeNull();
	});

	it("cuts the window at 7 days", () => {
		const inside = new Date(NOW - 7 * 24 * HOUR + 1000).toISOString();
		const outside = new Date(NOW - 7 * 24 * HOUR - 1000).toISOString();
		expect(
			partSuitePeak(lines(30, { startedAt: inside }), named1),
		).not.toBeNull();
		expect(partSuitePeak(lines(30, { startedAt: outside }), named1)).toBeNull();
	});

	it("leaves out lines with no memory, a whole slot or another kind", () => {
		const excluded = [
			...lines(10, { memory: null }),
			...lines(10, { wholeSlot: true }),
			...lines(30, { kind: "full" }),
		];
		expect(partSuitePeak([...lines(29), ...excluded], named1)).toBeNull();
	});

	it("counts red runs", () => {
		const red = lines(30, { verdict: "red" });
		expect(partSuitePeak(red, named1)?.samples).toBe(30);
	});
});

describe("readPartSuitePeak", () => {
	const write = (text: string) => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "part-peak-"));
		const file = path.join(dir, ".test-runs.jsonl");
		fs.writeFileSync(file, text);
		return file;
	};

	it("reads the ledger's lines, a torn one skipped", () => {
		const file = write(
			`${lines(30)
				.map((l) => JSON.stringify(l))
				.join("\n")}\n{"memory":{"wholeSlot":false`,
		);
		expect(
			readPartSuitePeak({ kind: "named", files: 1 }, { file, now: NOW }),
		).toEqual({
			peak: {
				kind: "named",
				sizedBy: "named",
				p99Mb: 30,
				samples: 30,
				bucket: "1",
				perFileMb: 0,
			},
		});
	});

	it("reads an absent ledger as thin", () => {
		const file = path.join(os.tmpdir(), "no-such-dir-5366", "ledger.jsonl");
		expect(
			readPartSuitePeak({ kind: "named", files: 1 }, { file, now: NOW }),
		).toEqual({ peak: null });
	});

	it("names why a ledger would not read", () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "part-peak-"));
		const got = readPartSuitePeak(
			{ kind: "named", files: 1 },
			{ file: dir, now: NOW },
		);
		expect(got).toHaveProperty("why");
	});

	describe("polled again", () => {
		afterEach(() => {
			vi.restoreAllMocks();
		});

		const text = (rows: Line[]) =>
			rows.map((l) => `${JSON.stringify(l)}\n`).join("");
		const poll = (file: string) =>
			readPartSuitePeak({ kind: "named", files: 1 }, { file, now: NOW });
		const bytesReadBy = (act: () => void) => {
			const whole = vi.spyOn(fs, "readFileSync");
			const part = vi.spyOn(fs, "readSync");
			act();
			expect(whole).not.toHaveBeenCalled();
			return part.mock.results.reduce((sum, r) => sum + Number(r.value), 0);
		};

		it("reads none of an unchanged log (#8666)", () => {
			const file = write(text(lines(30)));
			const first = poll(file);
			expect(bytesReadBy(() => expect(poll(file)).toEqual(first))).toBe(0);
		});

		it("reads only the rows appended since", () => {
			const file = write(text(lines(30)));
			poll(file);
			const added = text([line({ sum: 900 })]);
			fs.appendFileSync(file, added);
			expect(
				bytesReadBy(() =>
					expect(poll(file)).toMatchObject({
						peak: { samples: 31, p99Mb: 900 },
					}),
				),
			).toBe(added.length);
		});

		it("counts a log pruned into a new file afresh", () => {
			const file = write(text(lines(30)));
			poll(file);
			fs.writeFileSync(`${file}.new`, text(lines(40)));
			fs.renameSync(`${file}.new`, file);
			expect(poll(file)).toMatchObject({ peak: { samples: 40 } });
		});

		it("counts a last row with no newline once, before and after it is ended", () => {
			const file = write(text(lines(30)).trimEnd());
			expect(poll(file)).toMatchObject({ peak: { samples: 30 } });
			fs.appendFileSync(file, `\n${text(lines(1))}`);
			expect(poll(file)).toMatchObject({ peak: { samples: 31 } });
		});

		it("drops its rows once the log is gone", () => {
			const file = write(text(lines(30)));
			poll(file);
			fs.rmSync(file);
			expect(poll(file)).toEqual({ peak: null });
		});
	});
});

describe("partKindOfRoute", () => {
	it("tells a named or touched route, and no other, an --adopt one included", () => {
		expect(partKindOfRoute({ kind: "named", source: "named" })).toBe("named");
		expect(partKindOfRoute({ kind: "named", source: "retest" })).toBe("named");
		expect(partKindOfRoute({ kind: "touched", source: "own" })).toBe("touched");
		expect(partKindOfRoute({ kind: "named", source: "adopt" })).toBeNull();
		expect(partKindOfRoute({ kind: "changed", source: "changed" })).toBeNull();
		expect(partKindOfRoute(null)).toBeNull();
	});
});
