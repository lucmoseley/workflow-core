// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	judgeBound,
	parseCounts,
	project,
	reachableFloor,
	readHistory,
	recordReading,
} from "./gate-projection.js";
import { UPSTREAM_TRACKER } from "./workflow-core-config.js";

const DAY_MS = 864e5;

const projectDated = (...args: Parameters<typeof project>) => {
	const p = project(...args);
	if (!("metAt" in p)) throw new Error(`projected ${p.verdict}, not a date`);
	return p;
};

const NOW = Date.parse("2026-11-28T00:00:00Z");
const daysAgo = (d: number) => NOW - d * DAY_MS;

type Point = [days: number, a: number, b?: number];

const rowsOf = (points: Point[], extra: Point[][] = []) =>
	points.map(([d, a, b = 15], i) => ({
		repo: "o/r",
		issue: 1,
		command: "c",
		at: daysAgo(d),
		counts: [
			{ a, b, since: daysAgo(d) },
			...extra.map((series) => {
				const [, xa, xb = 15] = series[i] ?? [d, 0];
				return { a: xa, b: xb, since: daysAgo(d) };
			}),
		],
	}));

describe("a gate's met date projected from its rows", () => {
	it("reads met where every count reaches its floor", () => {
		expect(project([], [{ a: 15, b: 15 }], NOW)).toEqual({ verdict: "met" });
	});

	it("reads no-history on under a day of rows", () => {
		const p = project(rowsOf([[0.5, 1]]), [{ a: 1, b: 15 }], NOW);
		expect(p.verdict).toBe("no-history");
		expect(project([], [{ a: 1, b: 15 }], NOW).verdict).toBe("no-history");
	});

	it("reads on-track with a date inside the bound", () => {
		const p = projectDated(
			rowsOf([
				[4, 2],
				[2, 6],
			]),
			[{ a: 10, b: 15 }],
			NOW,
		);
		expect(p.verdict).toBe("on-track");
		expect(p.ratePerDay).toBe(2);
		expect(p.metAt).toBe(NOW + 2.5 * DAY_MS);
	});

	it("reads unreachable at a slow rate, with a date and the remaining count", () => {
		const p = projectDated(rowsOf([[10, 0]]), [{ a: 1, b: 15 }], NOW);
		expect(p).toMatchObject({
			verdict: "unreachable",
			remaining: 14,
			spanDays: 7,
		});
		expect(p.ratePerDay).toBeCloseTo(0.1);
		expect(p.metAt).toBeCloseTo(NOW + 140 * DAY_MS, -3);
	});

	it("reads unreachable at zero rate with no date, counting days unmoved from since", () => {
		const rows = rowsOf([[19, 0]]);
		rows.push({
			...rows[0],
			at: daysAgo(1),
			counts: [{ a: 0, b: 15, since: daysAgo(19) }],
		});
		const p = project(rows, [{ a: 0, b: 15 }], NOW);
		expect(p).toMatchObject({
			verdict: "unreachable",
			metAt: null,
			ratePerDay: 0,
			unmovedDays: 19,
		});
	});

	it("takes the rate over the trailing 7 days, so a rate that fell is the one judged", () => {
		const p = projectDated(
			rowsOf([
				[20, 0, 50],
				[7, 26, 50],
			]),
			[{ a: 30, b: 50 }],
			NOW,
		);
		expect(p.ratePerDay).toBeCloseTo(4 / 7);
		expect(p.verdict).toBe("unreachable");
	});

	it("judges several counts on the slowest", () => {
		const p = project(
			rowsOf([[7, 0]], [[[7, 0]]]),
			[
				{ a: 14, b: 15 },
				{ a: 1, b: 15 },
			],
			NOW,
		);
		expect(p).toMatchObject({ verdict: "unreachable", a: 1, remaining: 14 });
	});

	it("resets a count's series where it fell, never reading a negative rate", () => {
		const p = projectDated(
			rowsOf([
				[7, 40],
				[2, 0],
			]),
			[{ a: 4, b: 15 }],
			NOW,
		);
		expect(p.ratePerDay).toBe(2);
		expect(p.spanDays).toBe(2);
		expect(p.verdict).toBe("on-track");
	});
});

describe("a gate whose last row before the window is older than the window", () => {
	it("takes the rise from the count interpolated at the window's start", () => {
		const p = projectDated(rowsOf([[20, 0]]), [{ a: 10, b: 15 }], NOW);
		expect(p.ratePerDay).toBeCloseTo(0.5);
		expect(p.spanDays).toBe(7);
		expect(p.verdict).toBe("unreachable");
	});
});

describe("a count whose series reset under a day ago", () => {
	it("reads no-history, whether it fell at now or rose since", () => {
		const fellAtNow = project(rowsOf([[7, 40]]), [{ a: 0, b: 15 }], NOW);
		expect(fellAtNow.verdict).toBe("no-history");
		const rows = rowsOf([[7, 40]]);
		rows.push({
			...rows[0],
			at: NOW - DAY_MS / 12,
			counts: [{ a: 0, b: 15, since: NOW - DAY_MS / 12 }],
		});
		expect(project(rows, [{ a: 1, b: 15 }], NOW).verdict).toBe("no-history");
	});
});

describe("#6900: an event reading, one event short of met", () => {
	const buildUnmovedRows = (a: number, b: number) =>
		rowsOf([
			[10, a, b],
			[0, a, b],
		]);
	const verdictFor = (a: number, b: number) =>
		judgeBound(buildUnmovedRows(a, b), [{ a, b }], {
			basis: "x",
			repo: "o/r",
			now: NOW,
		}).verdict;

	it.each([
		[0, 1],
		[7, 8],
	])("passes the bound unmoved 10 d: %i of %i", (a, b) => {
		expect(project(buildUnmovedRows(a, b), [{ a, b }], NOW).verdict).toBe(
			"event",
		);
		expect(verdictFor(a, b)).toBe("pass");
	});

	it("still refuses a count two or more events short", () => {
		expect(verdictFor(0, 5)).toBe("unreachable");
		expect(verdictFor(0, 2)).toBe("unreachable");
	});
});

describe("#7873: a calendar-day count read in fractional days", () => {
	it("reads a decimal count whole, never its fraction's digits", () => {
		expect(parseCounts("14.2 of 21 days since 2026-11-28")).toEqual([
			{ a: 14.2, b: 21 },
		]);
	});

	it("reads no count from a number glued to a letter (#7873)", () => {
		expect(parseCounts("v14 of 21")).toEqual([]);
	});

	it("passes a day-age gate due 6.8 days out", () => {
		const rows = rowsOf([7, 5, 3, 1].map((d): Point => [d, 14.2 - d, 21]));
		const counts = parseCounts("14.2 of 21 days");
		expect(
			judgeBound(rows, counts, { basis: "", repo: "o/r", now: NOW }),
		).toEqual({ verdict: "pass" });
		expect(projectDated(rows, counts, NOW).metAt).toBeCloseTo(
			NOW + 6.8 * DAY_MS,
			-3,
		);
	});
});

describe("a founder round cited against the bound", () => {
	const adopter = "o/adopter";
	const rows = rowsOf([[8, 0]]);
	const counts = [{ a: 1, b: 15 }];
	const verdictFor = (basis: string, repo = UPSTREAM_TRACKER) =>
		judgeBound(rows, counts, { basis: `15 commits, ${basis}`, repo, now: NOW })
			.verdict;

	it.each([
		"past #5687 Q1's week",
		"past #5687 Q01's week",
		"past lucmoseley/workflow-core-tracker#5687 Q1's week",
		"past lucmoseley/workflow-core#5687 Q1's week",
		"past workflow-core#5687 Q1's week",
		"past Workflow-Core#5687 Q1's week",
		"past github.com/lucmoseley/workflow-core-tracker#5687 Q1's week",
		"past#5687 Q1's week",
		"see ruling-#5687 Q1",
		"(see #4925)#5687 Q1",
		"past the bound(#5687 Q1)",
		"past either/or(#5687 Q1)",
		"see:lucmoseley/workflow-core-tracker#5687 Q1",
	])("does not exempt the bound's own ruling: %s", (basis) => {
		expect(verdictFor(`longer wait ${basis}`)).toBe("unreachable");
	});

	it.each([
		"longer wait set by #4925 Q2",
		"Longer  Wait set in o/r#4925 Q2",
		"longer wait set at (#4925 Q2)",
	])(
		"exempts another founder round cited as setting the longer wait: %s (#8040)",
		(basis) => {
			expect(verdictFor(basis)).toBe("pass");
		},
	);

	it.each([
		"window per #1556 Q4. No longer wait is needed.",
		"window from #1556 Q4, so no longer wait applies",
		"longer wait set by #5687 Q1, window per #1556 Q4",
		"see #1556 Q4 — longer wait avoided by resizing",
		"no longer wait set by #4925 Q2",
		"#4925 Q2 set the longer wait",
	])(
		"does not exempt a round not cited as setting the longer wait: %s (#8040)",
		(basis) => {
			expect(verdictFor(basis)).toBe("unreachable");
		},
	);

	it("does not exempt a round cited only as a window warrant (#8040)", () => {
		expect(verdictFor("set by #4925 Q2")).toBe("unreachable");
		expect(verdictFor("15 is #1556 Q4 (A)'s about 15")).toBe("unreachable");
		expect(
			verdictFor("15 is #1556 Q4 (A)'s about 15; a longer wait is needed"),
		).toBe("unreachable");
	});

	it("reads no founder round in an HTML entity", () => {
		expect(verdictFor("longer wait past &#4925 Q2")).toBe("unreachable");
	});

	it("exempts the bound's numbers cited on another repo", () => {
		expect(verdictFor("longer wait set by o/r#5687 Q1")).toBe("pass");
	});

	it("reads a bare cite as the bound where no tracker resolves", () => {
		expect(verdictFor("longer wait past #5687 Q1", "")).toBe("unreachable");
	});

	it("reads a bare cite in an adopter as the adopter's own round", () => {
		expect(verdictFor("longer wait set by #5687 Q1", adopter)).toBe("pass");
		expect(verdictFor("longer wait past workflow-core#5687 Q1", adopter)).toBe(
			"unreachable",
		);
	});

	it("reads an upstream URL-shaped cite in an adopter as the bound", () => {
		expect(
			verdictFor(
				"longer wait past github.com/lucmoseley/workflow-core-tracker#5687 Q1",
				adopter,
			),
		).toBe("unreachable");
	});
});

describe("the floor a rate reaches within the bound", () => {
	it("gives the count the rate reaches within the bound", () => {
		expect(reachableFloor(3, 0.57)).toBe(6);
		expect(reachableFloor(3, 0)).toBe(3);
	});
});

describe("the history store", () => {
	let dir: string;
	let file: string;
	beforeEach(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), "gate-history-"));
		file = path.join(dir, "h.jsonl");
		vi.stubEnv("WFC_GATE_HISTORY", file);
	});
	afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

	const put = (at: number, reading: string, over: object = {}) =>
		expect(
			recordReading({
				repo: "O/R",
				issue: 1,
				command: "c",
				reading,
				at,
				...over,
			}),
		).toBeNull();
	const read = (over: object = {}) =>
		readHistory({ repo: "o/r", issue: 1, command: "c", ...over });

	it("writes one unchanged row a day and every changed count", () => {
		put(daysAgo(3), "0 of 15");
		put(daysAgo(2.9), "0 of 15");
		put(daysAgo(2.8), "1 of 15");
		put(daysAgo(1.5), "1 of 15");
		expect(
			read().map((r: { counts: { a: number }[] }) => r.counts[0].a),
		).toEqual([0, 1, 1]);
	});

	it("carries since across unchanged rows", () => {
		put(daysAgo(5), "2 of 15");
		put(daysAgo(3), "2 of 15");
		put(daysAgo(1), "2 of 15");
		expect(
			read().map((r: { counts: { since: number }[] }) => r.counts[0].since),
		).toEqual([daysAgo(5), daysAgo(5), daysAgo(5)]);
	});

	it("prunes rows past 14 days, keeping each gate's newest row", () => {
		put(daysAgo(30), "1 of 15");
		put(daysAgo(29), "2 of 15");
		put(daysAgo(30), "5 of 9", { issue: 2 });
		put(daysAgo(0), "3 of 15", { issue: 3 });
		expect(read().map((r: { at: number }) => r.at)).toEqual([daysAgo(29)]);
		expect(read({ issue: 2 })).toHaveLength(1);
	});

	it("reads a missing file and a corrupt line as no rows", () => {
		expect(read()).toEqual([]);
		put(daysAgo(2), "1 of 15");
		fs.appendFileSync(file, "{not json\n");
		put(daysAgo(1), "2 of 15");
		expect(read()).toHaveLength(2);
	});

	it("writes no row for a reading with no count", () => {
		put(daysAgo(1), "met: on main");
		expect(fs.existsSync(file)).toBe(false);
	});

	it("falls back to the command's rows where the issue has none, and prefers the issue's own", () => {
		put(daysAgo(3), "1 of 15", { issue: null });
		put(daysAgo(2), "2 of 15", { issue: 7 });
		expect(
			read({ issue: 9 }).map((r: { issue: number | null }) => r.issue),
		).toEqual([null, 7]);
		put(daysAgo(1), "4 of 15", { issue: 9, command: "other" });
		expect(
			read({ issue: 9 }).map((r: { command: string }) => r.command),
		).toEqual(["other"]);
	});
});
