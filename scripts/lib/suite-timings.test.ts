// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { stubGhScript } from "./gh-stub.ts";
import { mkScratchDir } from "./git-fixture.ts";
import { shellQuote } from "./sh-quote.mts";
import {
	formatShares,
	parseCsv,
	parseMeta,
	readNewestRun,
	readReports,
	reportRoot,
	shares,
	toCsv,
} from "./suite-timings.js";
import { notRunIds } from "./test-file-timings.js";

const ROOT = "/repo";

const dirs: string[] = [];
afterEach(() => {
	while (dirs.length > 0)
		fs.rmSync(dirs.pop() as string, { recursive: true, force: true });
});

const scratch = () => {
	const dir = mkScratchDir("suite-timings-");
	dirs.push(dir);
	return dir;
};

const readReport = (report: object, root = ROOT) => {
	const file = path.join(scratch(), "report.json");
	fs.writeFileSync(file, JSON.stringify(report));
	return readReports(file, root);
};

const buildFileResult = (name: string, duration: number, tests = 1) => ({
	name: `${ROOT}/${name}`,
	startTime: 0,
	endTime: 0,
	duration,
	status: "passed",
	assertionResults: Array.from({ length: tests }, () => ({ status: "passed" })),
});

describe("reportRoot (#2413)", () => {
	const buildNamed = (...names: string[]) => ({
		testResults: names.map((name) => ({ name })),
	});
	const here = new Set(["eslint.config.test.ts", "scripts/x.test.ts"]);
	const exists = (f: string) => here.has(f);
	const runner = "/home/runner/work/wc/wc/.claude/worktrees/isolated-1";

	it("takes this checkout's root where its names name files here", () => {
		expect(
			reportRoot(buildNamed(`${ROOT}/scripts/x.test.ts`), ROOT, exists),
		).toBe(ROOT);
	});

	it("falls back to this checkout's root where no name is a file here", () => {
		expect(reportRoot(buildNamed(`${ROOT}/a.test.ts`), ROOT, exists)).toBe(
			ROOT,
		);
	});

	it("takes another checkout's root from its names, as a runner's report has", () => {
		expect(
			reportRoot(
				buildNamed(
					`${runner}/eslint.config.test.ts`,
					`${runner}/scripts/x.test.ts`,
				),
				ROOT,
				exists,
			),
		).toBe(runner);
	});

	it("takes an isolated worktree under this checkout as the root its names sit under (#4352)", () => {
		const isolated = `${ROOT}/.claude/worktrees/isolated-2673`;
		const report = buildNamed(
			`${isolated}/eslint.config.test.ts`,
			`${isolated}/scripts/x.test.ts`,
		);
		expect(reportRoot(report, ROOT, exists)).toBe(isolated);
	});

	it("reads an isolated worktree's report relative to that worktree (#4352)", () => {
		const checkout = scratch();
		for (const f of here) {
			fs.mkdirSync(path.dirname(path.join(checkout, f)), { recursive: true });
			fs.writeFileSync(path.join(checkout, f), "");
		}
		const isolated = `${checkout}/.claude/worktrees/isolated-2673`;
		const report = buildNamed(
			`${isolated}/eslint.config.test.ts`,
			`${isolated}/scripts/x.test.ts`,
		);
		expect(readReport(report, checkout).map((r) => r.file)).toEqual([
			"eslint.config.test.ts",
			"scripts/x.test.ts",
		]);
	});

	it("takes the isolated worktree over this checkout while that worktree still exists (#4352)", () => {
		const isolated = `${ROOT}/.claude/worktrees/isolated-1`;
		const prefix = `${path.relative(ROOT, isolated)}/`;
		const existsInEither = (f: string) =>
			exists(f) || (f.startsWith(prefix) && exists(f.slice(prefix.length)));
		expect(
			reportRoot(
				buildNamed(`${isolated}/scripts/x.test.ts`),
				ROOT,
				existsInEither,
			),
		).toBe(isolated);
	});

	it("keeps a shared subdirectory in the names, where every file sits in one", () => {
		expect(
			reportRoot(buildNamed(`${runner}/scripts/x.test.ts`), ROOT, exists),
		).toBe(runner);
	});
});

describe("reading a vitest JSON report", () => {
	it("gives each file its duration in seconds, relative to the repo root, heaviest first", () => {
		const rows = readReport(
			{
				testResults: [
					buildFileResult("a.test.ts", 1000),
					buildFileResult("b.test.ts", 4000),
				],
			},
			ROOT,
		);
		expect(rows).toEqual([
			{ file: "b.test.ts", seconds: 4, tests: 1, status: "passed", notRun: [] },
			{ file: "a.test.ts", seconds: 1, tests: 1, status: "passed", notRun: [] },
		]);
	});

	it("names each file's cases that did not run by their suite titles and their own, so a local run can tell a like-for-like time (#6410)", () => {
		const live = {
			...buildFileResult("live.contract.test.ts", 500, 0),
			assertionResults: ["passed", "skipped", "pending", "todo", "failed"].map(
				(status) => ({ ancestorTitles: ["live"], title: status, status }),
			),
		};
		expect(readReport({ testResults: [live] }, ROOT)[0]?.notRun).toEqual(
			notRunIds(
				["skipped", "pending", "todo"].map((title) => ({
					titles: ["live", title],
					state: "skipped",
				})),
			),
		);
	});

	it("times a file by its duration, hooks included, not by its tests' endTime - startTime (#4313)", () => {
		const hooked = { ...buildFileResult("h.test.ts", 82_100), endTime: 63_100 };
		expect(readReport({ testResults: [hooked] }, ROOT)[0]?.seconds).toBe(82.1);
	});

	it("keeps a file missing its duration, with a null one rather than a zero (mantahostels#2039)", () => {
		expect(
			readReport(
				{
					testResults: [
						{
							name: `${ROOT}/x.test.ts`,
							status: "failed",
							assertionResults: [],
						},
					],
				},
				ROOT,
			),
		).toEqual([
			{
				file: "x.test.ts",
				seconds: null,
				tests: 0,
				status: "failed",
				notRun: [],
			},
		]);
	});

	it("returns no rows rather than throwing when the report carries no results", () => {
		expect(readReport({})).toEqual([]);
	});
});

describe("computing the percentile shares", () => {
	it("gives each slice its cumulative share of file-seconds", () => {
		expect(
			shares(
				[{ seconds: 50 }, { seconds: 30 }, { seconds: 10 }, { seconds: 10 }],
				[1, 2],
			).slices,
		).toEqual([
			{ top: 1, sharePct: 50 },
			{ top: 2, sharePct: 80 },
		]);
	});

	it("takes the median of an even count as the mean of the middle two", () => {
		expect(shares([{ seconds: 1 }, { seconds: 3 }]).medianSeconds).toBe(2);
	});

	it("leaves an untimed file out of the total and counts it separately (mantahostels#2039)", () => {
		const s = shares([{ seconds: 10 }, { seconds: null }], [1]);
		expect(s.totalSeconds).toBe(10);
		expect(s.timedFiles).toBe(1);
		expect(s.untimedFiles).toBe(1);
		expect(s.slices).toEqual([{ top: 1, sharePct: 100 }]);
	});

	it("counts every file when all of them are timed, so the untimed count is a real signal", () => {
		const s = shares([{ seconds: 10 }, { seconds: 5 }], [1]);
		expect(s.untimedFiles).toBe(0);
		expect(s.totalSeconds).toBe(15);
	});

	it("drops a slice wider than the dataset rather than reporting a short one as complete", () => {
		expect(shares([{ seconds: 1 }], [1, 5]).slices).toEqual([
			{ top: 1, sharePct: 100 },
		]);
	});

	it("names each slice and the median in the text a reader compares against the note", () => {
		const text = formatShares(shares([{ seconds: 3 }, { seconds: 1 }], [1]));
		expect(text).toContain("file-seconds: 4");
		expect(text).toContain("median file: 2 s");
		expect(text).toContain("top 1: 75%");
	});
});

describe("the CSV round trip", () => {
	it("returns the rows it was given, an untimed row included", () => {
		const rows = [
			{
				file: "a.test.ts",
				seconds: 4.2,
				tests: 3,
				status: "passed",
				notRun: ["0a1b2c3d4e5f", "f5e4d3c2b1a0"],
			},
			{
				file: "b.test.ts",
				seconds: null,
				tests: 0,
				status: "failed",
				notRun: [],
			},
		];
		const back = parseCsv(toCsv(rows, { sha: "abc", run: "2026-08-30" }));
		expect(back.rows).toEqual(rows);
		expect(back.meta).toEqual({ sha: "abc", run: "2026-08-30" });
	});

	it("tells an untimed cell from a genuine zero on the way back (mantahostels#2039)", () => {
		const rows = [
			{ file: "a.test.ts", seconds: 0, tests: 1, status: "passed", notRun: [] },
			{
				file: "b.test.ts",
				seconds: null,
				tests: 1,
				status: "passed",
				notRun: [],
			},
		];
		expect(parseCsv(toCsv(rows, {})).rows).toEqual(rows);
	});

	it.each([
		["no fifth column", "file,seconds,tests,status\na.test.ts,1.00,2,passed\n"],
		[
			"the skipped count written before #6410",
			"file,seconds,tests,status,skipped\na.test.ts,1.00,2,passed,0\n",
		],
	])(
		"reads a record with %s as naming no cases not run, not as none",
		(_what, csv) => {
			expect(parseCsv(csv).rows).toEqual([
				{
					file: "a.test.ts",
					seconds: 1,
					tests: 2,
					status: "passed",
					notRun: null,
				},
			]);
		},
	);

	it("writes the metadata above the header, so a reader meets the run's conditions first", () => {
		expect(toCsv([], { sha: "abc" }).split("\n").slice(0, 2)).toEqual([
			"# sha: abc",
			"file,seconds,tests,status,notRun",
		]);
	});
});

describe("reading key=value metadata", () => {
	it("collects every pair, keeping an `=` inside the value", () => {
		expect(parseMeta(["sha=abc", "command=a --out=b"]).meta).toEqual({
			sha: "abc",
			command: "a --out=b",
		});
	});

	it("names the first argument that is not a pair rather than skipping it", () => {
		expect(parseMeta(["sha=abc", "nope"]).bad).toBe("nope");
	});
});

describe("choosing the run a sharded run plans by (#4574)", () => {
	const Before = Date.parse("2026-11-06T10:00:00Z");
	const at = (msBefore: number) => new Date(Before - msBefore).toISOString();
	const buildListed = (
		id: number,
		createdMsBefore: number,
		doneMsBefore: number,
		over: Partial<{ status: string; conclusion: string | null }> = {},
	) => ({
		id,
		status: "completed",
		conclusion: "success",
		created_at: at(createdMsBefore),
		updated_at: at(doneMsBefore),
		head_sha: `sha${id}`,
		...over,
	});
	const tried = (
		runs: object[],
		refusal = "no valid artifacts found to download",
	) => {
		const dir = scratch();
		const listing = path.join(dir, "runs.json");
		fs.writeFileSync(listing, JSON.stringify({ workflow_runs: runs }));
		const { gh } = stubGhScript(
			dir,
			`#!/bin/sh\nif [ "$1" = run ]; then echo ${shellQuote(refusal)} >&2; exit 1; fi\ncat ${shellQuote(listing)}\n`,
		);
		vi.stubEnv("WFC_GH", gh);
		const seen: number[] = [];
		const newest = readNewestRun("o/r", Before, ROOT, (run: number) => {
			seen.push(run);
			return false;
		});
		expect(newest).toBeNull();
		return seen;
	};

	it("takes green runs finished before the planning run, newest first", () => {
		const runs = [
			buildListed(1, 900_000, 700_000),
			buildListed(3, 500_000, 300_000),
			buildListed(2, 600_000, 400_000),
		];
		expect(tried(runs)).toEqual([3, 2, 1]);
	});

	it("passes over a run holding artefacts but no vitest report, as a sweep still running does", () => {
		const runs = [
			buildListed(1, 900_000, 700_000),
			buildListed(2, 600_000, 400_000),
		];
		expect(
			tried(
				runs,
				"no artifact matches any of the names or patterns provided",
			),
		).toEqual([2, 1]);
	});

	it("passes over a run that finished inside the settle window, or after the planning run began", () => {
		const runs = [
			buildListed(1, 900_000, 700_000),
			buildListed(2, 300_000, 119_999),
			buildListed(3, 200_000, -60_000),
		];
		expect(tried(runs)).toEqual([1]);
	});

	it("passes over a run not green or not finished", () => {
		const runs = [
			buildListed(1, 900_000, 700_000),
			buildListed(2, 800_000, 600_000, { conclusion: "failure" }),
			buildListed(3, 800_000, 600_000, {
				status: "in_progress",
				conclusion: null,
			}),
		];
		expect(tried(runs)).toEqual([1]);
	});

	it("answers the same whatever order the runs are listed in", () => {
		const runs = [
			buildListed(1, 900_000, 700_000),
			buildListed(2, 600_000, 400_000),
		];
		expect(tried([...runs].reverse())).toEqual(tried(runs));
	});
});
