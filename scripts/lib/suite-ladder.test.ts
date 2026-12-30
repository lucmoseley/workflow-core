// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { mkScratchDir } from "./git-fixture.ts";
import { okOf } from "./present-testkit.ts";
import { carrying } from "./proc-fake.ts";
import { writePsStub } from "./ps-stub.ts";
import {
	isNextRunnerLine,
	readCarriedWeightOf,
	readPs,
	runningSuites,
	SUITE_LADDER_MEASURED_AT,
	SUITE_RESTING_MB,
	suiteRungMb,
} from "./suite-ladder.js";

describe("suiteRungMb, §6's table (#2558)", () => {
	it.each([
		[1, 1650],
		[2, 2150],
		[4, 3000],
		[5, 3350],
		[6, 3650],
		[10, 5200],
		[11, 5750],
		[15, 7850],
		[16, 8400],
		[17, 8900],
	])("rests %i vitest worker(s) on %i MB", (workers, mb) => {
		expect(suiteRungMb(workers)).toBe(mb);
	});

	it("keys each suite's resting figure on three workers a suite", () => {
		expect(SUITE_RESTING_MB).toEqual({
			1: suiteRungMb(3),
			2: suiteRungMb(6),
			3: suiteRungMb(9),
		});
	});
});

const ps = (lines: string[]) => lines.map((args) => ({ pid: null, args }));

describe("runningSuites, the runs `ps` shows (mantahostels#1906, #2560)", () => {
	it("counts the runner line, never the npm wrapper, a worker or a near-named binary", () => {
		expect(
			runningSuites(
				ps([
					"sh -c NODE_OPTIONS=--max-old-space-size=2048 vitest run",
					"node /r/node_modules/.bin/vitest-not-vitest run",
					"node /r/node_modules/.bin/vitest run",
					"node /r/node_modules/vitest/dist/workers/forks.js",
				]),
				undefined,
			),
		).toEqual({
			total: 1,
			watchers: 0,
			wholeWatchers: 0,
			whole: 1,
			workers: 5,
		});
	});

	it("reads an empty listing as nothing running", () => {
		expect(runningSuites([], undefined)).toEqual({
			total: 0,
			watchers: 0,
			wholeWatchers: 0,
			whole: 0,
			workers: 0,
		});
	});

	it("weighs a part-suite by its files, taking no whole slot", () => {
		expect(
			runningSuites(
				ps(["node /r/node_modules/.bin/vitest run a.test.ts"]),
				undefined,
			),
		).toEqual({
			total: 1,
			watchers: 0,
			wholeWatchers: 0,
			whole: 0,
			workers: 1,
		});
	});

	it("counts a watcher as whole, and as a watcher", () => {
		expect(
			runningSuites(ps(["node /r/node_modules/.bin/vitest"]), undefined),
		).toEqual({
			total: 1,
			watchers: 1,
			wholeWatchers: 1,
			whole: 1,
			workers: 5,
		});
	});

	it("skips a `vitest list` probe (#1180) and a shell or wrapper line (#1127)", () => {
		expect(
			runningSuites(
				ps([
					"node /r/node_modules/.bin/vitest list --changed HEAD",
					"timeout 300 node_modules/.bin/vitest run",
					"-bash node_modules/.bin/vitest run",
				]),
				undefined,
			),
		).toEqual({
			total: 0,
			watchers: 0,
			wholeWatchers: 0,
			whole: 0,
			workers: 0,
		});
		expect(
			isNextRunnerLine("build", "/usr/bin/zsh /r/node_modules/.bin/next build"),
		).toBe(false);
		expect(
			isNextRunnerLine("build", "node /r/node_modules/.bin/next build"),
		).toBe(true);
	});

	it("counts a line the other-runner reader names as a whole one-shot (#330)", () => {
		expect(runningSuites(ps(["pytest -x", "ls"]), () => [])).toEqual({
			total: 1,
			watchers: 0,
			wholeWatchers: 0,
			whole: 1,
			workers: 5,
		});
	});

	describe("a declared runner and the suites it started (#8405)", () => {
		const parents: Record<number, number> = {
			10: 1,
			11: 10,
			12: 11,
			13: 10,
			14: 10,
			20: 1,
		};
		const rows = (runner: string) => [
			{ pid: 10, args: runner },
			{ pid: 11, args: "timeout 600 python3 -m pytest -q tests" },
			{ pid: 12, args: "python3 -m pytest -q tests" },
			{ pid: 13, args: "node --test bot/a.test.js" },
			{ pid: 14, args: "node /r/node_modules/.bin/vitest run" },
		];
		const count = (list: { pid: number; args: string }[]) =>
			runningSuites(list, () => ["scripts/test.sh"], {
				parentOf: (pid) => parents[pid] ?? 0,
			});

		it.each([
			["sh scripts/test.sh", 1],
			["node scripts/test.sh", 1],
			["sh scripts/test.sh tests/test_a.py bot/a.test.js", 0],
		])("counts `%s` once, at one suite's workers", (runner, whole) => {
			expect(count(rows(runner))).toEqual({
				total: 1,
				watchers: 0,
				wholeWatchers: 0,
				whole,
				workers: 5,
			});
		});

		it("still counts a run it did not start", () => {
			expect(
				count([
					...rows("sh scripts/test.sh"),
					{ pid: 20, args: "python3 -m pytest -q tests" },
				]),
			).toEqual({
				total: 2,
				watchers: 0,
				wholeWatchers: 0,
				whole: 2,
				workers: 10,
			});
		});
	});
});

describe("a running run's carried weight (#2931)", () => {
	const bare = "node /r/node_modules/.bin/vitest run";

	it("weighs a runner by the weight its process carries over its words", () => {
		const carried = (pid: number | null) =>
			pid === 12 ? { resolvedFiles: 40, wholeSlot: false } : null;
		expect(
			runningSuites(
				[
					{ pid: 11, args: "bash -l" },
					{ pid: 12, args: bare },
					{ pid: 13, args: bare },
				],
				undefined,
				{ carriedOf: carried },
			),
		).toEqual({
			total: 2,
			watchers: 0,
			wholeWatchers: 0,
			whole: 1,
			workers: 5 + 5,
		});
	});

	describe("off WFC_PS and WFC_PROC", () => {
		const dir = mkScratchDir("ps-");
		afterAll(() => {
			fs.rmSync(dir, { recursive: true, force: true });
		});
		const readPsListing = (lines: string[]) => {
			vi.stubEnv("WFC_PS", writePsStub(dir, lines));
			return readPs();
		};

		it("splits a `pid=,args=` listing, a line with no pid keeping its words", () => {
			expect(readPsListing([`  12 ${bare}`, "COMMAND", "7 bash -l"])).toEqual({
				ok: true,
				rows: [
					{ pid: 12, args: bare },
					{ pid: null, args: "COMMAND" },
					{ pid: 7, args: "bash -l" },
					{ pid: null, args: "" },
				],
			});
		});

		it("reads an empty listing or a failed `ps` as unread", () => {
			expect(readPsListing([])).toEqual({
				ok: false,
				error: "ps listed nothing",
			});
			vi.stubEnv("WFC_PS", writePsStub(dir, [], { fails: true }));
			expect(readPs()).toEqual({ ok: false, error: "ps: cannot read /proc" });
		});

		it("reads each runner's launch record off its process", () => {
			const proc = path.join(dir, "proc");
			vi.stubEnv("WFC_PROC", proc);
			carrying(proc, 21, { resolvedFiles: 50, wholeSlot: false });
			carrying(proc, 22, {
				resolvedFiles: SUITE_LADDER_MEASURED_AT.files,
				wholeSlot: true,
			});
			const read = okOf(
				readPsListing([`21 ${bare}`, `22 ${bare}`, `23 ${bare} a.test.ts`]),
			);
			expect(
				runningSuites(read.rows, undefined, { carriedOf: readCarriedWeightOf }),
			).toEqual({
				total: 3,
				watchers: 0,
				wholeWatchers: 0,
				whole: 1,
				workers: 5 + 5 + 1,
			});
		});
	});
});
