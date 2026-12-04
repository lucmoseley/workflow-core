// @vitest-environment node

import cp, { spawn as realSpawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tmpRootWithMarkers } from "./lib/admission-testkit.ts";
import { noop } from "./lib/noop.js";
import {
	isolateEach,
	parkedChild,
	qdir,
	readJsonl,
} from "./lib/run-vitest-testkit.ts";
import { launch, touchedRepo } from "./lib/run-vitest-touched-testkit.ts";
import { readLaunch } from "./lib/suite-handoff.js";
import { readFailures } from "./lib/test-pass-marker.js";

isolateEach();

describe("the bare run takes only the touched tests (#2930)", () => {
	describe("a queued touched run killed on the fake clock (#5875)", () => {
		// guess: one short kill window, the other never due, advanced twice past the first, #5875
		const KillMs = 50;
		const NeverMs = 1000 * KillMs;
		const AdvanceMs = 2 * KillMs;

		async function killedLedger(
			timers: { stall: number; ceiling: number },
			extra: Record<string, unknown> = {},
		) {
			const dir = touchedRepo();
			fs.appendFileSync(path.join(dir, "lib/a.js"), "// edit\n");
			vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
			const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
			const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
			try {
				let spawned: () => void = noop;
				const up = new Promise<void>((resolve) => {
					spawned = resolve;
				});
				const done = launch(dir, () => ({}), ["--queue"], {
					gate: () => null,
					queueDir: qdir(),
					queueLog: path.join(qdir(), "exits.jsonl"),
					spawnFn: () => {
						spawned();
						return parkedChild();
					},
					...timers,
					...extra,
				});
				await up;
				await vi.advanceTimersByTimeAsync(AdvanceMs);
				await done;
			} finally {
				vi.useRealTimers();
				stderr.mockRestore();
				stdout.mockRestore();
			}
			return readJsonl(path.join(dir, ".claude/tmp/markers/.test-runs.jsonl"));
		}

		it.each([
			["ceiling", "killed", { stall: NeverMs, ceiling: KillMs }],
			["stall", "stalled", { stall: KillMs, ceiling: NeverMs }],
		])(
			"logs one killed at the %s as touched, not bare, with its session and files",
			async (_why, verdict, timers) => {
				const ledger = await killedLedger(timers, {
					session: "killed-touched-5875",
				});
				expect(ledger).toMatchObject([
					{
						kind: "touched",
						verdict,
						session: "killed-touched-5875",
						resolvedFiles: 1,
						touchedBase: "merge-base",
						wholeSlot: false,
					},
				]);
			},
		);

		it("takes the killed run's session from the environment, as a finished marker does", async () => {
			vi.stubEnv("CLAUDE_CODE_SESSION_ID", "env-touched-5875");
			const ledger = await killedLedger({ stall: NeverMs, ceiling: KillMs });
			expect(ledger).toMatchObject([
				{ kind: "touched", session: "env-touched-5875" },
			]);
		});
	});

	describe("selects from HEAD only inside a live commit-gate seat (#5320, #5273)", () => {
		function branch() {
			const dir = touchedRepo();
			const git = (...args: string[]) =>
				cp.execFileSync("git", args, {
					cwd: dir,
					stdio: "ignore",
				});
			git("update-ref", "refs/remotes/origin/main", "HEAD");
			fs.appendFileSync(path.join(dir, "lib/a.js"), "// own\n");
			git("commit", "-qam", "own");
			fs.appendFileSync(path.join(dir, "lib/chain.test.ts"), "// edit\n");
			return dir;
		}
		function tempRoot(holder: number) {
			const tmp = tmpRootWithMarkers(qdir(), {
				gates: [{ pid: holder, spawned: true }],
			});
			vi.stubEnv("TMPDIR", tmp);
			return tmp;
		}

		it("takes `head` inside a fixture gate seat: the commit's own test alone, carried on the launch", async () => {
			const dir = branch();
			tempRoot(process.pid);
			const { out, spawned } = await launch(dir);
			expect(spawned).toHaveLength(1);
			expect(spawned[0].args.slice(-1)).toEqual(["lib/chain.test.ts"]);
			expect(readLaunch(spawned[0].env)).toMatchObject({
				touched: true,
				touchedBase: "head",
			});
			expect(out).toContain("this commit's changes over HEAD");
		});

		it("records `head` on the ledger line of a gate run that selects nothing", async () => {
			const dir = branch();
			cp.execFileSync("git", ["checkout", "--", "lib/chain.test.ts"], {
				cwd: dir,
			});
			tempRoot(process.pid);
			const { spawned } = await launch(dir);
			expect(spawned).toEqual([]);
			const ledger = path.join(dir, ".claude/tmp/markers/.test-runs.jsonl");
			expect(readJsonl(ledger).at(-1)).toMatchObject({
				kind: "touched",
				touchedBase: "head",
			});
		});

		it("records `head` in a gate run's ceiling kill's scope (#5321, #5875)", async () => {
			const dir = branch();
			tempRoot(process.pid);
			await launch(dir, undefined, [], {
				spawnFn: () => parkedChild(),
				stall: 60_000,
				ceiling: 50,
			});
			expect(readFailures({ root: dir })).toMatchObject([
				{ ceilingKill: true, scope: { touchedBase: "head" } },
			]);
		});

		it("records `head` on a gate run's stall kill too (#5321)", async () => {
			const dir = branch();
			tempRoot(process.pid);
			await launch(dir, undefined, [], {
				spawnFn: () => parkedChild(),
				stall: 50,
				ceiling: 60_000,
			});
			expect(readFailures({ root: dir })).toMatchObject([
				{ stalled: true, scope: { touchedBase: "head" } },
			]);
		});

		it("takes `merge-base` with only the seat's variable set and a live seat outside its ancestry", async () => {
			const dir = branch();
			const stranger = realSpawn("sleep", ["30"], { stdio: "ignore" });
			onTestFinished(() => {
				stranger.kill();
			});
			const tmp = tempRoot(stranger.pid as number);
			vi.stubEnv("WFC_GATE_SEAT", path.join(tmp, "inherited.json"));
			const { out, spawned } = await launch(dir);
			expect(spawned).toHaveLength(1);
			expect(spawned[0].args.slice(-2)).toEqual([
				"lib/a.test.ts",
				"lib/chain.test.ts",
			]);
			expect(readLaunch(spawned[0].env)).toMatchObject({
				touchedBase: "merge-base",
			});
			expect(out).toContain("your own work since");
		});
	});
});
