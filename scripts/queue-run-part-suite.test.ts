// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { gateRepoName } from "./lib/gate-seat.js";
import { armTripwire, gateTripwire } from "./lib/peak-tripwire.js";
import { fixture, tick } from "./lib/queue-run-testkit.ts";
import { readRunFiles } from "./lib/run-memory.js";
import { WHOLE_SUITE_WORKERS, weighCarried } from "./lib/suite-bounded.js";
import { rungMb } from "./lib/suite-ladder.js";
import { main } from "./queue-run.js";

beforeEach(() => {
	vi.stubEnv("WFC_GATE_SEAT", undefined);
});

describe("queue-run.js", () => {
	describe("a command naming its test files, a part-suite (#5274, spec #5273 §7)", () => {
		const joinOf = async (command: string[]) => {
			const f = fixture();
			const weights: unknown[] = [];
			main(
				["--", ...command],
				f.options({
					gate: undefined,
					gateRead: (_command: string, weight: unknown) => {
						weights.push(weight);
						return null;
					},
				}),
			);
			await tick();
			const [marker] = f.readMarkers();
			return {
				weights,
				marker: JSON.parse(
					fs.readFileSync(path.join(f.dir, marker as string), "utf8"),
				),
			};
		};

		it.each([
			["pytest", "tests/test_a.py"],
			["python3", "-m", "unittest", "tests.test_a"],
			["node", "--test", "a.test.js"],
		])(
			"joins and polls %s as a part-suite, its file count unread so the rung charges a whole suite's workers",
			async (...command) => {
				const { weights, marker } = await joinOf(command);
				expect(weights).toEqual([{ resolvedFiles: null, wholeSlot: false }]);
				expect(marker.part).toBe(true);
				expect(marker.files).toBeUndefined();
				expect(
					weighCarried(
						weights[0] as { resolvedFiles: number | null; wholeSlot: boolean },
					).workers,
				).toBe(WHOLE_SUITE_WORKERS);
			},
		);

		const capReader = () => {
			const f = fixture();
			const gateLog = path.join(f.dir, "gate-runs.jsonl");
			fs.writeFileSync(
				gateLog,
				[1201, 2340, 565, 577, 900]
					.map(
						(peakTreeMb) =>
							`${JSON.stringify({ repo: gateRepoName(), command: "bash test/all.sh", outcome: "pass", runS: 300, peakTreeMb })}\n`,
					)
					.join(""),
			);
			const caps: unknown[] = [];
			const read = (
				_command: string,
				_weight: unknown,
				_climb: number,
				reads: { capMb?: number },
			) => {
				caps.push(reads.capMb);
				return null;
			};
			return { f, gateLog, caps, read };
		};

		it("hands the gate its repo's measured whole-run peak as the most it is charged (#5802)", async () => {
			const { f, gateLog, caps, read } = capReader();
			main(
				["--", "node", "--test", "a.test.js"],
				f.options({ gate: undefined, gateRead: read, gateLog }),
			);
			await tick();
			expect(caps).toEqual([2340]);
		});

		it("hands a whole native run, alone or chained after a named one, its repo's measured whole-run peak, and a wrapper none (#5877)", async () => {
			const { f, gateLog, caps, read } = capReader();
			const commands = [
				"pytest",
				"python3 -m unittest discover tests",
				"python3 -m unittest discover tests -k name",
				"python3 -m pytest -q tests/",
				"node --test",
				"pytest tests/test_a.py && pytest",
				"npm run test:py -- scripts",
			];
			for (const command of commands) {
				main(
					["--", ...command.split(" ")],
					f.options({ gate: undefined, gateRead: read, gateLog }),
				);
				await tick();
			}
			expect(caps).toEqual([2340, 2340, 2340, 2340, 2340, 2340, undefined]);
		});

		it("charges a declared runner naming its test files a whole suite's workers, uncapped (#8405)", async () => {
			const { f, gateLog, caps, read } = capReader();
			const host = path.join(f.dir, "declaring");
			fs.mkdirSync(path.join(host, ".claude"), { recursive: true });
			fs.writeFileSync(
				path.join(host, ".claude/workflow-core.json"),
				JSON.stringify({ contract: 1, suiteRunners: ["scripts/test.sh"] }),
			);
			vi.stubEnv("CLAUDE_PROJECT_DIR", host);
			const weights: unknown[] = [];
			main(
				["--", "sh", "scripts/test.sh", "a.test.js"],
				f.options({
					gate: undefined,
					gateRead: (...given: Parameters<typeof read>) => {
						weights.push(given[1]);
						return read(...given);
					},
					gateLog,
				}),
			);
			await tick();
			expect(caps).toEqual([undefined]);
			expect(weights).toEqual([{ resolvedFiles: null, wholeSlot: false }]);
		});

		it("records a capped run in the test run store, so a kill beside it trips the peak tripwire (#5812)", async () => {
			const f = fixture();
			const gateLog = path.join(f.dir, "gate-runs.jsonl");
			fs.writeFileSync(
				gateLog,
				[2340, 2340, 2340, 2340, 2340]
					.map(
						(peakTreeMb) =>
							`${JSON.stringify({ repo: gateRepoName(), command: "bash test/all.sh", outcome: "pass", runS: 300, peakTreeMb })}\n`,
					)
					.join(""),
			);
			const runStore = path.join(f.dir, "runs");
			const admitted =
				(capMb?: number) =>
				(
					_c: string,
					_w: unknown,
					_m: number,
					reads: { onAdmission?: (a: object) => void },
				) => {
					reads.onAdmission?.({
						mode: "ladder",
						cause: "unsized",
						rungMb: 3400,
						climbMb: 0,
						...(capMb === undefined ? {} : { capMb }),
					});
					return null;
				};
			const done = main(
				["--", "pytest", "tests/test_a.py"],
				f.options({
					gate: undefined,
					gateRead: admitted(2340),
					gateLog,
					runStore,
				}),
			);
			await tick();
			const child = f.spawned[0].child;
			child.emit("spawn");
			const runs = () => readRunFiles(runStore).runs;
			expect(runs()).toEqual([
				expect.objectContaining({
					session: "s1",
					argv: ["pytest", "tests/test_a.py"],
					mode: "ladder",
					admission: expect.objectContaining({ capMb: 2340 }),
				}),
			]);
			const [run] = runs();
			const killAt = Date.parse(run.at) + 500;
			const tripFile = path.join(f.dir, "peak-tripwire.json");
			armTripwire({ session: "s0", now: killAt - 60_000, file: tripFile });
			expect(
				gateTripwire({
					file: tripFile,
					now: killAt + 1000,
					readIncidents: () => {
						const at = new Date(killAt).toISOString();
						return {
							incidents: [
								{
									kills: [
										{
											at,
											pid: 4242,
											uid: 1000,
											name: "python",
											kind: "test run",
											jobId: null,
											testRun: {
												role: "worker",
												session: "s1",
												kind: "named",
												argv: ["pytest", "tests/test_a.py"],
												files: ["tests/test_a.py"],
												fileCount: 1,
												repo: "r",
											},
											gateRun: null,
											badness: 700,
											rssMiB: 900,
											availMiB: null,
											swapFreeMiB: null,
											signals: 1,
										},
									],
									first: at,
									last: at,
									unjoined: null,
									testUnjoined: null,
								},
							],
							why: null,
						};
					},
					readRunFiles: () => readRunFiles(runStore),
				}),
			).toMatchObject({ cause: "tripped" });
			child.emit("exit", 0, null);
			expect(await done).toBe(0);
			expect(runs()[0].endedAt).toEqual(expect.any(String));

			const uncapped = path.join(f.dir, "uncapped");
			const plain = main(
				["--", "pytest", "tests/test_a.py"],
				f.options({
					gate: undefined,
					gateRead: admitted(),
					gateLog,
					runStore: uncapped,
				}),
			);
			await tick();
			f.spawned[1].child.emit("exit", 0, null);
			expect(await plain).toBe(0);
			expect(readRunFiles(uncapped).runs).toEqual([]);
		});

		it("charges it uncapped where no gate command has 5 measured runs", async () => {
			const f = fixture();
			const caps: unknown[] = [];
			main(
				["--", "pytest", "tests/test_a.py"],
				f.options({
					gate: undefined,
					gateLog: path.join(f.dir, "absent.jsonl"),
					gateRead: (
						_c: string,
						_w: unknown,
						_m: number,
						reads: { capMb?: number },
					) => {
						caps.push(reads.capMb);
						return null;
					},
				}),
			);
			await tick();
			expect(caps).toEqual([undefined]);
		});

		it("charges it uncapped where the gate-run record will not read", async () => {
			const f = fixture();
			const gateLog = path.join(f.dir, "unreadable-gate-runs");
			fs.mkdirSync(gateLog);
			const caps: unknown[] = [];
			main(
				["--", "pytest", "tests/test_a.py"],
				f.options({
					gate: undefined,
					gateLog,
					gateRead: (
						_c: string,
						_w: unknown,
						_m: number,
						reads: { capMb?: number },
					) => {
						caps.push(reads.capMb);
						return null;
					},
				}),
			);
			await tick();
			expect(caps).toEqual([undefined]);
		});

		it("records a capped whole run in the test run store as whole (#5877)", async () => {
			// measured, lucmoseley/health-and-fitness#318
			const HealthPeak = 550;
			const f = fixture();
			const gateLog = path.join(f.dir, "gate-runs.jsonl");
			fs.writeFileSync(
				gateLog,
				new Array(5)
					.fill(HealthPeak)
					.map(
						(peakTreeMb) =>
							`${JSON.stringify({ repo: gateRepoName(), command: "sh scripts/test.sh", outcome: "pass", runS: 30, peakTreeMb })}\n`,
					)
					.join(""),
			);
			const runStore = path.join(f.dir, "runs");
			const weights: unknown[] = [];
			const done = main(
				["--", "python3", "-m", "unittest", "discover", "tests"],
				f.options({
					gate: undefined,
					gateLog,
					runStore,
					gateRead: (
						_c: string,
						weight: unknown,
						_m: number,
						reads: { capMb?: number; onAdmission?: (a: object) => void },
					) => {
						weights.push(weight);
						reads.onAdmission?.({
							mode: "ladder",
							cause: "unsized",
							rungMb: rungMb(HealthPeak),
							climbMb: 0,
							capMb: reads.capMb,
						});
						return null;
					},
				}),
			);
			await tick();
			const child = f.spawned[0].child;
			child.emit("spawn");
			expect(weights).toEqual([null]);
			expect(readRunFiles(runStore).runs).toEqual([
				expect.objectContaining({
					kind: "whole",
					argv: ["python3", "-m", "unittest", "discover", "tests"],
					admission: expect.objectContaining({ capMb: HealthPeak }),
				}),
			]);
			child.emit("exit", 0, null);
			expect(await done).toBe(0);
		});

		it("still joins a run naming no file whole", async () => {
			const { weights, marker } = await joinOf(["pytest"]);
			expect(weights).toEqual([null]);
			expect(marker.part).toBeUndefined();
		});

		it("runs at the bound a wait only the count cap holds, as a part-suite does", async () => {
			const f = fixture();
			main(
				["--", "pytest", "tests/test_a.py"],
				f.options({ gate: () => ({ limb: "count" }), timeoutMs: -1 }),
			);
			await tick();
			expect(f.spawned).toHaveLength(1);
		});
	});
});
