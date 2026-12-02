// @vitest-environment node

import { describe, expect, it } from "vitest";
import type { Job, Push, Run } from "./ci-billing.js";
import {
	clampUntil,
	dailyMeanBand,
	dailySeries,
	dayWindows,
	filterRuns,
	foldPushes,
	foldShareRows,
	monthlyProjection,
	parseCommitLog,
	pushCommitStats,
	summarise,
	windowSpanDays,
} from "./ci-billing.js";
import { present } from "./present-testkit.ts";

const buildJob = (seconds: number, conclusion = "success") => ({
	conclusion,
	started_at: "2026-08-14T10:00:00Z",
	completed_at: new Date(
		Date.parse("2026-08-14T10:00:00Z") + seconds * 1000,
	).toISOString(),
});

const inFlight = {
	conclusion: null,
	started_at: "2026-08-14T10:00:00Z",
	completed_at: null,
};

const buildRun = (over: Record<string, unknown> = {}) => ({
	id: 1,
	event: "push",
	head_sha: "aaa",
	created_at: "2026-08-14T10:00:00Z",
	...over,
});

const oneRun = (jobs: Job[], over: Record<string, unknown> = {}) =>
	summarise([buildRun(over)], () => jobs);

describe("a job's own minutes", () => {
	it("measures the job's own start-to-finish", () => {
		expect(oneRun([buildJob(107)]).actual).toBeCloseTo(107 / 60);
	});

	it("counts a job still in flight as unfinished — not as zero minutes", () => {
		const s = oneRun([inFlight]);
		expect(s.unfinished).toBe(1);
		expect(s.billed).toBe(0);
	});

	it("counts a missing or unparseable timestamp as unfinished", () => {
		expect(
			oneRun([
				{ started_at: null, completed_at: "x" },
				{ started_at: "not-a-date", completed_at: "also-not" },
			]).unfinished,
		).toBe(2);
	});

	it("rejects a job that finished before it started as bad data", () => {
		expect(
			oneRun([
				{
					started_at: "2026-08-14T10:01:00Z",
					completed_at: "2026-08-14T10:00:00Z",
				},
			]).unfinished,
		).toBe(1);
	});
});

describe("billed minutes — per job, rounded UP", () => {
	it("rounds a part-minute up to the whole minute", () => {
		expect(oneRun([buildJob(1)]).billed).toBe(1);
		expect(oneRun([buildJob(59)]).billed).toBe(1);
		expect(oneRun([buildJob(61)]).billed).toBe(2);
		expect(oneRun([buildJob(107)]).billed).toBe(2);
	});

	it("bills nothing for a job the if: guard skipped", () => {
		expect(oneRun([buildJob(300, "skipped")]).billed).toBe(0);
	});

	it("bills a failed job", () => {
		expect(oneRun([buildJob(90, "failure")]).billed).toBe(2);
	});

	it("bills a cancelled job for the time it ran", () => {
		expect(oneRun([buildJob(90, "cancelled")]).billed).toBe(2);
	});
});

describe("summarise", () => {
	const jobsOf = (map: Record<number, Job[]>) => (r: Run) =>
		map[Number(r.id)] || [];

	it("totals jobs, actual and billed, and reports the round-up ratio", () => {
		const runs = [buildRun({ id: 1 }), buildRun({ id: 2, head_sha: "bbb" })];
		const s = summarise(
			runs,
			jobsOf({ 1: [buildJob(61), buildJob(61)], 2: [buildJob(61)] }),
		);
		expect(s.runs).toBe(2);
		expect(s.jobs).toBe(3);
		expect(s.actual).toBeCloseTo(3.05, 5);
		expect(s.billed).toBe(6);
		expect(s.ratio).toBeCloseTo(6 / 3.05, 5);
	});

	it("counts an unfinished job without billing it, and says how many", () => {
		const s = summarise([buildRun()], jobsOf({ 1: [buildJob(61), inFlight] }));
		expect(s.jobs).toBe(2);
		expect(s.unfinished).toBe(1);
		expect(s.billed).toBe(2);
		expect(s.actual).toBeCloseTo(61 / 60, 5);
	});

	it("counts a skipped job without billing it, and says how many", () => {
		const s = summarise(
			[buildRun()],
			jobsOf({ 1: [buildJob(61), buildJob(9, "skipped")] }),
		);
		expect(s.jobs).toBe(2);
		expect(s.skipped).toBe(1);
		expect(s.billed).toBe(2);
	});

	it("collapses the several runs one push fires to a single push", () => {
		const runs = [
			buildRun({ id: 1, head_sha: "aaa" }),
			buildRun({ id: 2, head_sha: "aaa" }),
			buildRun({ id: 3, head_sha: "bbb" }),
		];
		const s = summarise(
			runs,
			jobsOf({ 1: [buildJob(30)], 2: [buildJob(30)], 3: [buildJob(30)] }),
		);
		expect(s.pushes).toBe(2);
		expect(s.billedPerPush).toBeCloseTo(1.5, 5);
	});

	it("counts only push-triggered runs as pushes", () => {
		const runs = [
			buildRun({ id: 1, event: "push", head_sha: "aaa" }),
			buildRun({ id: 2, event: "schedule", head_sha: "sss" }),
			buildRun({ id: 3, event: "workflow_dispatch", head_sha: "ddd" }),
		];
		const s = summarise(
			runs,
			jobsOf({ 1: [buildJob(30)], 2: [buildJob(30)], 3: [buildJob(30)] }),
		);
		expect(s.pushes).toBe(1);
		expect(s.billed).toBe(3);
	});

	it("buckets by UTC day, sorted, with each day's own push count", () => {
		const runs = [
			buildRun({ id: 1, created_at: "2026-08-15T23:00:00Z", head_sha: "aaa" }),
			buildRun({ id: 2, created_at: "2026-08-14T01:00:00Z", head_sha: "bbb" }),
			buildRun({ id: 3, created_at: "2026-08-14T02:00:00Z", head_sha: "bbb" }),
		];
		const s = summarise(
			runs,
			jobsOf({ 1: [buildJob(30)], 2: [buildJob(30)], 3: [buildJob(30)] }),
		);
		expect(s.perDay.map((d: { day: string }) => d.day)).toEqual([
			"2026-08-14",
			"2026-08-15",
		]);
		expect(s.perDay[0]).toMatchObject({
			runs: 2,
			jobs: 2,
			billed: 2,
			pushes: 1,
		});
		expect(s.perDay[1]).toMatchObject({
			runs: 1,
			jobs: 1,
			billed: 1,
			pushes: 1,
		});
	});

	it("survives an empty window without dividing by zero", () => {
		const s = summarise([], () => []);
		expect(s).toMatchObject({
			runs: 0,
			jobs: 0,
			billed: 0,
			ratio: 0,
			pushes: 0,
		});
		expect(s.billedPerPush).toBe(0);
	});
});

describe("monthlyProjection", () => {
	it("defaults to GitHub Free's 2,000 minutes", () => {
		expect(
			present(monthlyProjection({ billed: 10, pushes: 1 }, 1)).allowance,
		).toBe(2000);
	});

	it("reports negative headroom once the projection passes the allowance", () => {
		const p = present(monthlyProjection({ billed: 834, pushes: 186 }, 5, 3000));
		expect(p.perMonth).toBeCloseTo(5004, 5);
		expect(p.usedPct).toBeCloseTo(166.8, 1);
		expect(p.headroomPct).toBeLessThan(0);
	});

	it("prices against an allowance other than the default", () => {
		const p = present(monthlyProjection({ billed: 100, pushes: 10 }, 2, 1500));
		expect(p.allowance).toBe(1500);
		expect(p.usedPct).toBe(100);
	});

	it("scales a part-window to a 30-day month and prices the allowance", () => {
		const p = present(monthlyProjection({ billed: 100, pushes: 20 }, 2, 3000));
		expect(p.perMonth).toBe(1500);
		expect(p.pushesPerDay).toBe(10);
		expect(p.usedPct).toBe(50);
		expect(p.headroomPct).toBe(50);
	});

	it("refuses a zero-length window rather than returning Infinity", () => {
		expect(monthlyProjection({ billed: 100, pushes: 20 }, 0)).toBeNull();
	});
});

describe("the day a run is bucketed on", () => {
	const days = (createdAt: unknown) =>
		oneRun([], { created_at: createdAt }).perDay.map(
			(d: { day: string }) => d.day,
		);

	it("buckets on UTC, not the machine's UTC+8", () => {
		expect(days("2026-08-14T23:30:00Z")).toEqual(["2026-08-14"]);
	});

	it("files a run under no day where GitHub gave no readable timestamp", () => {
		expect(days(null)).toEqual([]);
		expect(days("not a date")).toEqual([]);
	});
});

describe("filterRuns", () => {
	const runs = [
		buildRun({ id: 1, event: "push" }),
		buildRun({ id: 2, event: "pull_request" }),
		buildRun({ id: 3, event: "schedule" }),
	];

	it("drops the events named and keeps everything else", () => {
		const kept = filterRuns(runs, ["pull_request"]);
		expect(kept.map((r: { id: number }) => r.id)).toEqual([1, 3]);
	});

	it("keeps every run when nothing is excluded", () => {
		expect(filterRuns(runs, []).length).toBe(3);
		expect(filterRuns(runs).length).toBe(3);
	});
});

describe("summarise — per-workflow billed split", () => {
	const jobsOf = (map: Record<number, Job[]>) => (r: Run) =>
		map[Number(r.id)] || [];

	it("splits billed minutes by workflow and gives each its share", () => {
		const runs = [
			buildRun({ id: 1, name: "Lint and tests" }),
			buildRun({ id: 2, name: "Python", head_sha: "bbb" }),
			buildRun({ id: 3, name: "Lint and tests", head_sha: "ccc" }),
		];
		const s = summarise(
			runs,
			jobsOf({ 1: [buildJob(120)], 2: [buildJob(60)], 3: [buildJob(120)] }),
		);
		expect(s.perWorkflow).toEqual([
			{ workflow: "Lint and tests", runs: 2, jobs: 2, billed: 4, pct: 80 },
			{ workflow: "Python", runs: 1, jobs: 1, billed: 1, pct: 20 },
		]);
	});

	it("names an unnamed workflow rather than dropping its minutes", () => {
		const s = summarise(
			[buildRun({ id: 1, name: undefined })],
			jobsOf({ 1: [buildJob(60)] }),
		);
		expect(s.perWorkflow[0].workflow).toBe("(unnamed)");
		expect(s.perWorkflow[0].billed).toBe(1);
	});

	it("gives a zero-billed window shares of zero, not NaN", () => {
		const s = summarise(
			[buildRun({ id: 1, name: "Python" })],
			jobsOf({ 1: [] }),
		);
		expect(s.perWorkflow[0].pct).toBe(0);
	});
});

describe("foldShareRows", () => {
	const buildRow = (pct: number, billed = pct, jobs = 1) => ({
		pct,
		billed,
		jobs,
	});

	it("folds the rows under the threshold into one other line", () => {
		const { shown, tail } = foldShareRows(
			[buildRow(80), buildRow(19), buildRow(0.6), buildRow(0.4)],
			1,
		);
		expect(shown.map((r: { pct: number }) => r.pct)).toEqual([80, 19]);
		expect(tail).toEqual({ count: 2, jobs: 2, billed: 1, pct: 1 });
	});

	it("keeps a row sitting exactly on the threshold", () => {
		const { shown, tail } = foldShareRows(
			[buildRow(50), buildRow(1), buildRow(0.9)],
			1,
		);
		expect(shown.map((r: { pct: number }) => r.pct)).toEqual([50, 1]);
		expect(tail).toEqual({ count: 1, jobs: 1, billed: 0.9, pct: 0.9 });
	});

	it("reports no tail at all when nothing falls under the threshold", () => {
		const { shown, tail } = foldShareRows([buildRow(60), buildRow(40)], 1);
		expect(shown.length).toBe(2);
		expect(tail).toBeNull();
	});

	it("folds nothing at a zero threshold, however small the row", () => {
		const { shown, tail } = foldShareRows([buildRow(99.9), buildRow(0.1)], 0);
		expect(shown.map((r: { pct: number }) => r.pct)).toEqual([99.9, 0.1]);
		expect(tail).toBeNull();
	});
});

describe("summarise — per-event billed split", () => {
	const jobsOf = (map: Record<number, Job[]>) => (r: Run) =>
		map[Number(r.id)] || [];

	it("splits billed minutes by trigger event and gives each its share", () => {
		const runs = [
			buildRun({ id: 1, event: "push" }),
			buildRun({ id: 2, event: "pull_request", head_sha: "bbb" }),
			buildRun({ id: 3, event: "push", head_sha: "ccc" }),
		];
		const s = summarise(
			runs,
			jobsOf({ 1: [buildJob(120)], 2: [buildJob(60)], 3: [buildJob(120)] }),
		);
		expect(s.perEvent).toEqual([
			{ event: "push", runs: 2, jobs: 2, billed: 4, pct: 80 },
			{ event: "pull_request", runs: 1, jobs: 1, billed: 1, pct: 20 },
		]);
	});

	it("reports pull_request minutes rather than absorbing them into push", () => {
		const s = summarise(
			[
				buildRun({ id: 1, event: "push" }),
				buildRun({ id: 2, event: "pull_request", head_sha: "bbb" }),
			],
			jobsOf({ 1: [buildJob(60)], 2: [buildJob(180)] }),
		);
		const pr = s.perEvent.find(
			(e: { event: string }) => e.event === "pull_request",
		);
		if (!pr) throw new Error("no pull_request row");
		expect(pr).toMatchObject({ runs: 1, jobs: 1, billed: 3 });
		expect(pr.pct).toBeCloseTo(75, 5);
	});

	it("names an eventless run rather than dropping its minutes", () => {
		const s = summarise(
			[buildRun({ id: 1, event: undefined })],
			jobsOf({ 1: [buildJob(60)] }),
		);
		expect(s.perEvent[0].event).toBe("(unknown)");
		expect(s.perEvent[0].billed).toBe(1);
	});

	it("gives a zero-billed window shares of zero, not NaN", () => {
		const s = summarise([buildRun({ id: 1 })], jobsOf({ 1: [] }));
		expect(s.perEvent[0].pct).toBe(0);
	});
});

describe("summarise — per-job billed split", () => {
	const jobsOf = (map: Record<number, Job[]>) => (r: Run) =>
		map[Number(r.id)] || [];
	const buildNamed = (name: string, seconds: number) => ({
		...buildJob(seconds),
		name,
	});

	it("splits billed minutes by job name across workflows", () => {
		const runs = [
			buildRun({ id: 1, name: "CI" }),
			buildRun({ id: 2, name: "document-guards", head_sha: "bbb" }),
		];
		const s = summarise(
			runs,
			jobsOf({
				1: [buildNamed("Lint and tests", 120), buildNamed("Python", 60)],
				2: [buildNamed("Document guards", 60)],
			}),
		);
		expect(s.perJob).toEqual([
			{
				job: "Lint and tests",
				workflow: "CI",
				jobs: 1,
				billed: 2,
				pct: 50,
			},
			{
				job: "Document guards",
				workflow: "document-guards",
				jobs: 1,
				billed: 1,
				pct: 25,
			},
			{ job: "Python", workflow: "CI", jobs: 1, billed: 1, pct: 25 },
		]);
	});

	it("labels a job name with the first workflow that used it, and still sums both", () => {
		const s = summarise(
			[
				buildRun({ id: 1, name: "CI" }),
				buildRun({ id: 2, name: "other", head_sha: "b" }),
			],
			jobsOf({ 1: [buildNamed("Tests", 60)], 2: [buildNamed("Tests", 60)] }),
		);
		expect(s.perJob).toEqual([
			{ job: "Tests", workflow: "CI", jobs: 2, billed: 2, pct: 100 },
		]);
	});

	it("gives a zero-billed window job shares of zero, not NaN", () => {
		const s = summarise([buildRun({ id: 1 })], jobsOf({ 1: [] }));
		expect(s.perJob).toEqual([]);
		const z = summarise([buildRun({ id: 1 })], jobsOf({ 1: [buildJob(0)] }));
		expect(z.perJob[0].pct).toBe(0);
	});

	it("names an unnamed job rather than dropping its minutes", () => {
		const s = summarise([buildRun({ id: 1 })], jobsOf({ 1: [buildJob(60)] }));
		expect(s.perJob[0].job).toBe("(unnamed)");
		expect(s.perJob[0].billed).toBe(1);
	});
});

describe("summarise — run attempts", () => {
	const jobsOf = () => [];

	it("counts the runs carrying a second attempt", () => {
		const s = summarise(
			[
				buildRun({ id: 1, run_attempt: 1 }),
				buildRun({ id: 2, run_attempt: 2 }),
				buildRun({ id: 3 }),
			],
			jobsOf,
		);
		expect(s.rerunRuns).toBe(1);
	});
});

describe("parseCommitLog", () => {
	const log = "\0aaa\n\ndocs/a.md\ndocs/b.md\n\0bbb\n\nscripts/x.js\n\0ccc\n";

	it("reads each commit's sha and the files it touched, oldest first", () => {
		expect(parseCommitLog(log)).toEqual([
			{ sha: "aaa", files: ["docs/a.md", "docs/b.md"] },
			{ sha: "bbb", files: ["scripts/x.js"] },
			{ sha: "ccc", files: [] },
		]);
	});

	it("returns nothing for an empty log rather than one blank commit", () => {
		expect(parseCommitLog("")).toEqual([]);
		expect(parseCommitLog("\n")).toEqual([]);
	});
});

describe("a push read as docs-only", () => {
	const docsOnly = (files: string[]) =>
		foldPushes([{ sha: "c1", files }], ["c1"]).pushes[0].docsOnly;

	it("is true when every path is prose or under a docs tree", () => {
		expect(docsOnly(["docs/doc-map.md", "CLAUDE.md", ".claude/x.json"])).toBe(
			true,
		);
	});

	it("is false as soon as one path is code", () => {
		expect(docsOnly(["docs/a.md", "scripts/x.js"])).toBe(false);
	});

	it("is null — not false — when nothing is known to have changed", () => {
		expect(docsOnly([])).toBeNull();
	});
});

describe("foldPushes", () => {
	const commits = [
		{ sha: "c1", files: ["docs/a.md"] },
		{ sha: "c2", files: ["docs/b.md"] },
		{ sha: "c3", files: ["scripts/x.js"] },
		{ sha: "c4", files: ["docs/c.md"] },
	];

	it("gives each push the commits since the previous push head", () => {
		const p = foldPushes(commits, ["c2", "c4"]);
		expect(p.pushes).toEqual([
			{
				sha: "c2",
				commits: 2,
				files: ["docs/a.md", "docs/b.md"],
				docsOnly: true,
			},
			{
				sha: "c4",
				commits: 2,
				files: ["scripts/x.js", "docs/c.md"],
				docsOnly: false,
			},
		]);
	});

	it("counts commits after the last push head as not yet pushed", () => {
		expect(foldPushes(commits, ["c2"]).unpushedCommits).toBe(2);
	});

	it("reports push heads absent from this history rather than silently dropping them", () => {
		const p = foldPushes(commits, ["c2", "zzz"]);
		expect(p.missingHeads).toEqual(["zzz"]);
		expect(p.pushes.length).toBe(1);
	});
});

describe("pushCommitStats", () => {
	const buildPush = (
		commits: number,
		docsOnly: boolean | null = false,
	): Push => ({
		sha: `s${commits}`,
		commits,
		files: [],
		docsOnly,
	});

	it("reports mean, median and the single-commit share", () => {
		const s = pushCommitStats([
			buildPush(1, true),
			buildPush(1, false),
			buildPush(2, false),
			buildPush(4, false),
		]);
		expect(s.pushes).toBe(4);
		expect(s.commits).toBe(8);
		expect(s.mean).toBe(2);
		expect(s.median).toBe(1.5);
		expect(s.singleCommitShare).toBe(50);
		expect(s.docsOnlyShare).toBe(25);
	});

	it("takes the middle value as the median of an odd count", () => {
		const s = pushCommitStats([buildPush(5), buildPush(1), buildPush(2)]);
		expect(s.median).toBe(2);
	});

	it("leaves an unclassifiable push out of the docs-only denominator", () => {
		const s = pushCommitStats([buildPush(1, true), buildPush(1, null)]);
		expect(s.docsOnlyShare).toBe(100);
		expect(s.unclassified).toBe(1);
	});

	it("survives no pushes at all without dividing by zero", () => {
		expect(pushCommitStats([])).toMatchObject({
			pushes: 0,
			mean: 0,
			median: 0,
			singleCommitShare: 0,
			docsOnlyShare: 0,
		});
	});
});

describe("dailySeries", () => {
	it("fills a day with no runs at all with zero, not a gap", () => {
		const perDay = [
			{ day: "2026-08-14", billed: 10 },
			{ day: "2026-08-16", billed: 30 },
		];
		expect(dailySeries(perDay, "2026-08-14", "2026-08-16")).toEqual([
			10, 0, 30,
		]);
	});

	it("ignores a day outside the window asked for", () => {
		const perDay = [
			{ day: "2026-08-13", billed: 99 },
			{ day: "2026-08-14", billed: 10 },
		];
		expect(dailySeries(perDay, "2026-08-14", "2026-08-14")).toEqual([10]);
	});
});

describe("dailyMeanBand", () => {
	it("puts a 95% band on the daily mean with Student's t, not the normal", () => {
		const b = present(dailyMeanBand([50, 75, 100, 125, 150]));
		expect(b.n).toBe(5);
		expect(b.mean).toBe(100);
		expect(b.sd).toBeCloseTo(39.53, 2);
		expect(b.halfWidth).toBeCloseTo(2.776 * (39.53 / Math.sqrt(5)), 1);
		expect(b.lo).toBeCloseTo(b.mean - b.halfWidth, 5);
		expect(b.hi).toBeCloseTo(b.mean + b.halfWidth, 5);
	});

	it("floors the low end at zero", () => {
		expect(present(dailyMeanBand([1, 1, 1, 1, 200])).lo).toBe(0);
	});

	it("refuses a band on fewer than two days rather than returning NaN", () => {
		expect(dailyMeanBand([100])).toBeNull();
		expect(dailyMeanBand([])).toBeNull();
	});

	it("projects the band onto a 30-day month", () => {
		const b = present(dailyMeanBand([50, 75, 100, 125, 150]));
		expect(b.monthlyLo).toBeCloseTo(b.lo * 30, 5);
		expect(b.monthlyHi).toBeCloseTo(b.hi * 30, 5);
	});
});

describe("clampUntil", () => {
	const now = new Date("2026-08-19T09:00:00Z");

	it("clamps a window running into today", () => {
		expect(clampUntil("2026-08-25", now)).toBe("2026-08-18");
		expect(clampUntil("2026-08-19", now)).toBe("2026-08-18");
	});

	it("leaves a window that already closed alone", () => {
		expect(clampUntil("2026-08-18", now)).toBe("2026-08-18");
		expect(clampUntil("2026-08-01", now)).toBe("2026-08-01");
	});
});

describe("dayWindows", () => {
	it("splits an inclusive window into one entry per UTC day", () => {
		expect(dayWindows("2026-08-14", "2026-08-18")).toEqual([
			"2026-08-14",
			"2026-08-15",
			"2026-08-16",
			"2026-08-17",
			"2026-08-18",
		]);
	});

	it("gives a single-day window one day, not none", () => {
		expect(dayWindows("2026-08-14", "2026-08-14")).toEqual(["2026-08-14"]);
	});

	it("keeps every day of the fortnight the re-measure runs", () => {
		expect(dayWindows("2026-08-15", "2026-08-28")).toHaveLength(14);
	});

	it("crosses a month boundary", () => {
		expect(dayWindows("2026-08-30", "2026-09-02")).toEqual([
			"2026-08-30",
			"2026-08-31",
			"2026-09-01",
			"2026-09-02",
		]);
	});

	it("yields nothing for a reversed window rather than looping", () => {
		expect(dayWindows("2026-08-18", "2026-08-14")).toEqual([]);
	});
});

describe("windowSpanDays", () => {
	it("counts an inclusive window, both ends", () => {
		expect(windowSpanDays("2026-08-14", "2026-08-18")).toBeCloseTo(5, 2);
		expect(windowSpanDays("2026-08-14", "2026-08-14")).toBeCloseTo(1, 2);
	});
});

describe("summarise — a run with no usable timestamp", () => {
	it("counts it in the totals and invents no day row", () => {
		const s = summarise(
			[
				{ id: 1, event: "push", head_sha: "a", created_at: null },
				{
					id: 2,
					event: "push",
					head_sha: "b",
					created_at: "2026-08-14T10:00:00Z",
				},
			],
			() => [buildJob(60)],
		);
		expect(s.billed).toBe(2);
		expect(s.perDay.map((d: { day: string }) => d.day)).toEqual(["2026-08-14"]);
	});
});

describe("foldPushes — a push whose file list is incomplete", () => {
	const buildCommit = (sha: string, files: string[]) => ({ sha, files });

	it("is unclassifiable when any one commit listed no files", () => {
		const { pushes } = foldPushes(
			[buildCommit("m", []), buildCommit("d", ["docs/x.md"])],
			["d"],
		);
		expect(pushes[0].commits).toBe(2);
		expect(pushes[0].docsOnly).toBeNull();
	});

	it("still classifies a push whose commits all listed files", () => {
		const { pushes } = foldPushes(
			[buildCommit("a", ["docs/x.md"]), buildCommit("d", [".claude/y.json"])],
			["d"],
		);
		expect(pushes[0].docsOnly).toBe(true);
	});
});
