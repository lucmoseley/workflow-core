// @vitest-environment node

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { isDead } from "./lib/process-fixture.ts";
import { ceilingKillRow, runPytest } from "./lib/pytest-child.js";
import {
	buildScope,
	CEILING_ENV,
	dirs,
	fakePytest,
	POLL_MS,
	POLL_TRIES,
	type PytestCall,
	repo,
	runPytestSandbox,
	wrap,
} from "./lib/run-pytest-testkit.ts";
import { shellQuote } from "./lib/sh-quote.mts";
import { DEADLINE_ENV } from "./lib/suite-ceiling.js";
import { readFailures, readMarkers } from "./lib/test-pass-marker.js";
import { probeUserScope } from "./lib/user-scope.js";
import { waitUntil } from "./lib/wait-for.ts";
import { restoreStderr, spyStderr } from "./lib/write-fd-testkit.ts";

runPytestSandbox();

// #3520 guess: half the 10 s test timeout
const GONE_WAIT_MS = 5000;

describe("the suite ceiling (#2702)", () => {
	const FarCeiling = "60000";
	const buildLowered = (dir: string) => ({
		[CEILING_ENV]: "1000",
		[DEADLINE_ENV]: path.join(dir, "deadline"),
	});

	const untilGone = (pid: number) =>
		waitUntil(`pid ${pid} to exit`, () => isDead(pid), {
			timeoutMs: GONE_WAIT_MS,
		});

	async function killedOnceRecorded(
		python: string,
		readCalls: () => PytestCall[],
		root: string,
	) {
		for (const [key, value] of Object.entries({
			...buildLowered(root),
			WFC_PYTHON: python,
		}))
			vi.stubEnv(key, value);
		const recorded = () => {
			try {
				return readCalls().length > 0;
			} catch {
				return false;
			}
		};
		const schedule = (fire: () => void) => {
			let tries = 0;
			const poll = () => {
				if (recorded() || ++tries >= POLL_TRIES) fire();
				else timer = setTimeout(poll, POLL_MS);
			};
			let timer = setTimeout(poll, 0);
			return () => clearTimeout(timer);
		};
		const stderr = spyStderr();
		try {
			const result = await runPytest([], root, {
				handOff: path.join(root, "scope.json"),
				inflightFile: path.join(root, "inflight.json"),
				schedule,
			});
			return {
				...result,
				stderr: stderr.mock.calls.map(([text]) => text).join(""),
			};
		} finally {
			restoreStderr();
		}
	}

	it("kills pytest and its children and forces the run red, though the plugin said green", async () => {
		const root = repo();
		const [python, readCalls] = fakePytest(
			{ passed: true, scope: buildScope() },
			0,
			{
				grandchild: true,
				inflight: { open: [], finished: 0, collected: 0 },
			},
		);
		const r = await killedOnceRecorded(python, readCalls, root);

		expect(r.forcedRed).toBe(true);
		expect(r.stderr).toContain("SUITE CEILING");
		expect(fs.existsSync(buildLowered(root)[DEADLINE_ENV])).toBe(false);
		const [call] = readCalls();
		expect(call?.pid).toBeTypeOf("number");
		expect(call?.grandchild).toBeTypeOf("number");
		await untilGone(call?.pid as number);
		await untilGone(call?.grandchild as number);
	});

	it("names the tests pytest reported in flight with their stage, how many never started and how many finished", async () => {
		const root = repo();
		const [python, readCalls] = fakePytest(undefined, 0, {
			inflight: {
				open: [{ nodeid: "scripts/test_slow.py::test_crawls", stage: "call" }],
				finished: 41,
				collected: 50,
			},
		});
		const r = await killedOnceRecorded(python, readCalls, root);

		expect(r.stderr).toMatch(/at the 1\.0s ceiling \(#2667\)/);
		expect(r.stderr).toContain(
			"In flight:\n  scripts/test_slow.py::test_crawls — call",
		);
		expect(r.stderr).toContain("Never started: 8 test(s).");
		expect(r.stderr).toContain("Finished: 41 test(s).");
		expect(r.ceilingKill).toMatchObject({
			ceilingMs: 1000,
			inflight: {
				open: [{ nodeid: "scripts/test_slow.py::test_crawls", stage: "call" }],
				finished: 41,
				collected: 50,
			},
		});
	});

	it("gives a kill's fail-store row the ceiling, its duration, the tests in flight with their stage and the never-started and finished counts (#4776)", () => {
		const row = ceilingKillRow(
			{
				at: "2026-11-10T12:00:01.002Z",
				ceilingMs: 1000,
				elapsedMs: 1002,
				inflight: {
					open: [
						{ nodeid: "scripts/test_slow.py::test_crawls", stage: "call" },
					],
					finished: 41,
					collected: 50,
				},
			},
			{
				sha: "a".repeat(40),
				startedAtMs: Date.parse("2026-11-10T12:00:00Z"),
				argv: ["scripts"],
				sessionId: null,
				lander: false,
				scope: null,
			},
		);

		expect(row).toEqual({
			sha: "a".repeat(40),
			at: "2026-11-10T12:00:01.002Z",
			suite: "pytest",
			startedAt: "2026-11-10T12:00:00.000Z",
			durationMs: 1002,
			ceilingKill: true,
			ceilingMs: 1000,
			testsInFlight: [
				{ nodeid: "scripts/test_slow.py::test_crawls", stage: "call" },
			],
			testsFinished: 41,
			testsNeverStarted: 8,
			argv: ["scripts"],
			sessionId: null,
		});
	});

	it("carries a touched run's launch scope on its kill's row (#5321, #5900)", () => {
		const row = ceilingKillRow(
			{
				at: "2026-11-10T12:00:01Z",
				ceilingMs: 1000,
				elapsedMs: 1000,
				inflight: null,
			},
			{
				sha: "a".repeat(40),
				startedAtMs: Date.parse("2026-11-10T12:00:00Z"),
				argv: [],
				sessionId: null,
				lander: false,
				scope: {
					touched: true,
					resolvedFiles: 2,
					leftOut: [],
					touchedBase: "head",
				},
			},
		);
		expect(row.scope).toEqual({
			touched: true,
			resolvedFiles: 2,
			leftOut: [],
			touchedBase: "head",
		});
	});

	it("leaves a kill's row with no tests named where pytest reported none in flight", () => {
		const row = ceilingKillRow(
			{
				at: "2026-11-10T12:00:01Z",
				ceilingMs: 1000,
				elapsedMs: 1001,
				inflight: null,
			},
			{
				sha: "a".repeat(40),
				startedAtMs: 0,
				argv: [],
				sessionId: null,
				lander: true,
				scope: null,
			},
		);

		expect(row).toMatchObject({
			testsInFlight: null,
			testsNeverStarted: null,
			testsFinished: null,
			lander: true,
		});
	});

	it("says the never-started count is unavailable where pytest reported no collected count", async () => {
		const root = repo();
		const [python, readCalls] = fakePytest(undefined, 0, {
			inflight: { open: [], finished: 3, collected: null },
		});
		const r = await killedOnceRecorded(python, readCalls, root);

		expect(r.stderr).toContain("Never started: unavailable");
		expect(r.stderr).toContain("Finished: 3 test(s).");
	});

	it("exits 1 and records no marker on a ceiling kill, though the plugin said green", async () => {
		const root = repo();
		const [python] = fakePytest({ passed: true, scope: buildScope() }, 0, {});
		const r = await wrap(python, root, ["--full"], buildLowered(root));

		expect(r.status).toBe(1);
		expect(r.stderr).toContain("SUITE CEILING");
		expect(readMarkers({ root })).toEqual([]);
		expect(readFailures({ root })).toEqual([
			expect.objectContaining({
				suite: "pytest",
				ceilingKill: true,
				ceilingMs: 1000,
			}),
		]);
	});

	it("says the list is unavailable where pytest reported none", async () => {
		const root = repo();
		const [python] = fakePytest(undefined, 0, {});
		const r = await wrap(python, root, ["--full"], buildLowered(root));

		expect(r.status).toBe(1);
		expect(r.stderr).toContain("so the list is unavailable");
		expect(r.stderr).not.toContain("In flight:");
	});

	it("writes the deadline and pytest's group where the environment names a file, and drops it once the run settles", async () => {
		const root = repo();
		const env = {
			[CEILING_ENV]: FarCeiling,
			[DEADLINE_ENV]: path.join(root, "deadline"),
		};
		const [python, readCalls] = fakePytest(undefined, 0);
		await wrap(python, root, ["--full"], env);

		const [call] = readCalls();
		expect(call?.deadline).toMatch(new RegExp(`^\\d+ ${call?.pid}\\n$`));
		expect(fs.existsSync(env[DEADLINE_ENV])).toBe(false);
	});

	it("leaves a run that closes inside the ceiling its own verdict", async () => {
		const root = repo();
		const [python] = fakePytest({ passed: true, scope: buildScope() }, 0);
		const r = await wrap(python, root, ["--full"], {
			[CEILING_ENV]: FarCeiling,
		});

		expect(r.status).toBe(0);
		expect(r.stderr).not.toContain("SUITE CEILING");
		expect(readMarkers({ root })).toHaveLength(1);
	});
});

describe("the task cap (#3401)", () => {
	const units = () =>
		spawnSync(
			"systemctl",
			[
				"--user",
				"list-units",
				"--all",
				"--no-legend",
				`wfc-test-${process.pid}-*`,
			],
			{ encoding: "utf8" },
		).stdout.trim();
	const running = (needle: string) =>
		(spawnSync("pgrep", ["-f", needle], { encoding: "utf8" }).stdout ?? "")
			.split("\n")
			.filter(Boolean);

	it.skipIf(probeUserScope().length === 0)(
		"stops a fork chain at the cap, fails the run naming it, and leaves nothing in the scope running",
		async () => {
			const root = repo();
			const dir = fs.realpathSync(
				fs.mkdtempSync(path.join(os.tmpdir(), "forkchain-")),
			);
			dirs.push(dir);
			const link = path.join(dir, "link.sh");
			fs.writeFileSync(link, '#!/bin/sh\n"$0" &\nsleep 30\n', {
				mode: 0o755,
			});
			const python = path.join(dir, "python3");
			fs.writeFileSync(
				python,
				`#!/bin/sh\nsetsid ${shellQuote(link)} &\nsleep 1\n`,
				{ mode: 0o755 },
			);

			const r = await wrap(python, root, ["-q"], { WFC_RUN_TASKS_MAX: "16" });

			expect(r.status).toBe(1);
			expect(r.stderr).toContain("TASK CAP");
			expect(r.stderr).toContain("cap at 16 tasks");
			expect(readMarkers({ root })).toHaveLength(0);
			await waitUntil("the scope to empty", () => {
				expect(running(dir)).toEqual([]);
				expect(units()).toBe("");
			});
		},
	);
});
