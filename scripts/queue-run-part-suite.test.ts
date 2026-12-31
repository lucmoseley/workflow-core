// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { gateRepoName } from "./lib/gate-seat.js";
import { armTripwire, gateTripwire } from "./lib/peak-tripwire.js";
import { buildFixture, tick } from "./lib/queue-run-testkit.ts";
import { readRunFiles } from "./lib/run-memory.js";
import { WHOLE_SUITE_WORKERS, weighCarried } from "./lib/suite-bounded.js";
import { rungMb } from "./lib/suite-ladder.js";
import { waitUntil } from "./lib/wait-for.ts";
import { main } from "./queue-run.js";

describe("queue-run.js", () => {
	describe("a command naming its test files, a part-suite (#5274, spec #5273 §7)", () => {
		const joinOf = async (command: string[]) => {
			const f = buildFixture();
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

		const declareTestScript = (dir: string) => {
			const host = path.join(dir, "declaring");
			fs.mkdirSync(path.join(host, ".claude"), { recursive: true });
			fs.writeFileSync(
				path.join(host, ".claude/workflow-core.json"),
				JSON.stringify({ contract: 1, suiteRunners: ["scripts/test.sh"] }),
			);
			vi.stubEnv("CLAUDE_PROJECT_DIR", host);
		};

		const capReader = () => {
			const f = buildFixture();
			const gateLog = path.join(f.dir, "gate-runs.jsonl");
			fs.writeFileSync(
				gateLog,
				[1201, 2340, 565, 577, 900]
					.map(
						(peakTreeMb) =>
							`${JSON.stringify({ at: new Date().toISOString(), repo: gateRepoName(), command: "bash test/all.sh", outcome: "pass", runS: 300, peakTreeMb })}\n`,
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

		it("hands a whole native run, alone or chained after a named one, its repo's measured whole-run peak (#5877)", async () => {
			const { f, gateLog, caps, read } = capReader();
			fs.writeFileSync(
				path.join(f.dir, "package.json"),
				JSON.stringify({
					scripts: { "test:py": "node scripts/run-pytest.js" },
				}),
			);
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
			expect(caps).toEqual([2340, 2340, 2340, 2340, 2340, 2340, 2340]);
		});

		it("charges a declared runner naming its test files no more than its repo's measured whole-run peak, on a whole suite's workers (#8530)", async () => {
			const { f, gateLog, caps, read } = capReader();
			declareTestScript(f.dir);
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
			expect(caps).toEqual([2340]);
			expect(weights).toEqual([{ resolvedFiles: null, wholeSlot: false }]);
		});

		it("charges a script-launched run of files it has run before their own sampled peak, below the whole run's (#8530)", async () => {
			const { f, gateLog, caps, read } = capReader();
			declareTestScript(f.dir);
			const namedRunLog = path.join(f.dir, "named-run-peaks.jsonl");
			for (const [i, mb] of [180, 206, 190].entries()) {
				let reads = 0;
				const done = main(
					["--", "sh", "scripts/test.sh", "tests/test_bot_flag.py"],
					f.options({
						gate: undefined,
						gateRead: read,
						gateLog,
						capLogs: { landerLog: null, namedRunLog },
						sampleMs: 1,
						treeSample: () => {
							reads += 1;
							return { kb: mb * 1024, pids: [] };
						},
					}),
				);
				await tick();
				const { child } = f.spawned[i] as (typeof f.spawned)[number];
				Object.assign(child, { pid: 1 }).emit("spawn");
				await waitUntil("a second sample", () =>
					expect(reads).toBeGreaterThan(1),
				);
				child.emit("exit", 0, null);
				expect(await done).toBe(0);
			}
			expect(caps).toEqual([2340, 180, 206]);
		});

		const declarePytestScript = (dir: string, body: string) => {
			const host = path.join(dir, "scripted");
			fs.mkdirSync(host, { recursive: true });
			fs.writeFileSync(
				path.join(host, "package.json"),
				JSON.stringify({ scripts: { test: body } }),
			);
			vi.stubEnv("CLAUDE_PROJECT_DIR", host);
		};

		const inScripted = (dir: string) => {
			const cwd = path.join(dir, "scripted");
			return { worktree: { toplevel: cwd, cwd } };
		};

		const chargesOf = async (body: string, commands: string[][]) => {
			const { f, gateLog, caps, read } = capReader();
			declarePytestScript(f.dir, body);
			const namedRunLog = path.join(f.dir, "named-run-peaks.jsonl");
			fs.writeFileSync(
				namedRunLog,
				`${JSON.stringify({ at: new Date().toISOString(), command: "python3 -m pytest -q -n 2", files: ["tests/test_a.py"], peakMb: 200, code: 0 })}\n`,
			);
			const wholeSlots: unknown[] = [];
			for (const command of commands) {
				main(
					["--", ...command],
					f.options({
						...inScripted(f.dir),
						gate: undefined,
						gateLog,
						capLogs: { landerLog: null, namedRunLog },
						gateRead: (...given: Parameters<typeof read>) => {
							wholeSlots.push((given[1] as { wholeSlot?: boolean })?.wholeSlot);
							return read(...given);
						},
					}),
				);
				await tick();
			}
			return { caps, wholeSlots };
		};

		const Wrapped = "node scripts/lib/resolve-core.js scripts/run-pytest.js";

		it("charges a package script running the pytest wrapper as the pytest run it starts (#8726)", async () => {
			const { caps, wholeSlots } = await chargesOf(Wrapped, [
				["npm", "run", "test", "tests/test_a.py"],
				["npm", "run", "test", "--", "tests/test_a.py"],
				["npm", "test", "--", "tests/test_a.py"],
				["npm", "run", "test"],
				["npm", "run", "test", "--", "tests/"],
			]);
			expect(caps).toEqual([200, 200, 200, 2340, 2340]);
			expect(wholeSlots).toEqual([false, false, false, undefined, undefined]);
		});

		it.each([
			["a flag it does not know", Wrapped, ["--", "--nope", "tests/test_a.py"]],
			["a chaining script", `${Wrapped} && echo done`, []],
		])(
			"queues a package script as a whole suite with no cap where it has %s (#8726)",
			async (_, body, given) => {
				const { caps, wholeSlots } = await chargesOf(body, [
					["npm", "run", "test", ...given],
				]);
				expect(caps).toEqual([undefined]);
				expect(wholeSlots).toEqual([undefined]);
			},
		);

		it("keeps today's charge for a package script run from another directory (#8726)", async () => {
			const { caps } = await chargesOf(Wrapped, [
				["bash", "-c", "cd web && npm run test"],
			]);
			expect(caps).toEqual([undefined]);
		});

		it("records the peak of a package script's named pytest run under its files (#8726)", async () => {
			const { f, gateLog, read } = capReader();
			declarePytestScript(f.dir, Wrapped);
			const namedRunLog = path.join(f.dir, "named-run-peaks.jsonl");
			let reads = 0;
			const done = main(
				["--", "npm", "run", "test", "tests/test_a.py"],
				f.options({
					...inScripted(f.dir),
					gate: undefined,
					gateRead: read,
					gateLog,
					capLogs: { landerLog: null, namedRunLog },
					sampleMs: 1,
					treeSample: () => {
						reads += 1;
						return { kb: 180 * 1024, pids: [] };
					},
				}),
			);
			await tick();
			const [marker = ""] = f.readMarkers();
			const queued = fs.readFileSync(path.join(f.dir, marker), "utf8");
			expect(JSON.parse(queued).chargeMb).toBeLessThan(1000);
			const { child } = f.spawned[0] as (typeof f.spawned)[number];
			Object.assign(child, { pid: 1 }).emit("spawn");
			await waitUntil("a second sample", () =>
				expect(reads).toBeGreaterThan(1),
			);
			child.emit("exit", 0, null);
			expect(await done).toBe(0);
			expect(JSON.parse(fs.readFileSync(namedRunLog, "utf8"))).toMatchObject({
				command: "pytest -n 2",
				files: ["tests/test_a.py"],
				peakMb: 180,
			});
		});

		it("charges a shell line of test files run in turn on their own peaks, and one running them at once on the whole run's (#8715)", async () => {
			const { f, gateLog, caps, read } = capReader();
			const namedRunLog = path.join(f.dir, "named-run-peaks.jsonl");
			fs.writeFileSync(
				namedRunLog,
				[200, 600]
					.map(
						(peakMb, i) =>
							`${JSON.stringify({ at: new Date().toISOString(), command: "python3", files: [`test_${i}.py`], peakMb, code: 0 })}\n`,
					)
					.join(""),
			);
			for (const line of [
				"python3 test_0.py; python3 test_1.py | tail -3",
				"python3 test_0.py & python3 test_1.py; wait",
			]) {
				main(
					["--", "bash", "-c", line],
					f.options({
						gate: undefined,
						gateRead: read,
						gateLog,
						capLogs: { landerLog: null, namedRunLog },
					}),
				);
				await tick();
			}
			expect(caps).toEqual([600, 2340]);
		});

		it("records nothing for a run that ended on its spawn sample (#8530)", async () => {
			const f = buildFixture();
			const namedRunLog = path.join(f.dir, "named-run-peaks.jsonl");
			const done = main(
				["--", "pytest", "tests/test_a.py"],
				f.options({
					capLogs: { landerLog: null, namedRunLog },
					treeSample: () => ({ kb: 1024, pids: [] }),
				}),
			);
			await tick();
			const child = f.spawned[0].child;
			Object.assign(child, { pid: 1 }).emit("spawn");
			child.emit("exit", 0, null);
			expect(await done).toBe(0);
			expect(fs.existsSync(namedRunLog)).toBe(false);
		});

		it("says so and records nothing where the run's memory would not read (#8530)", async () => {
			const f = buildFixture();
			const namedRunLog = path.join(f.dir, "named-run-peaks.jsonl");
			const done = main(
				["--", "pytest", "tests/test_a.py"],
				f.options({
					capLogs: { landerLog: null, namedRunLog },
					treeSample: () => {
						throw new Error("EACCES");
					},
				}),
			);
			await tick();
			const child = f.spawned[0].child;
			Object.assign(child, { pid: 1 }).emit("spawn");
			child.emit("exit", 0, null);
			expect(await done).toBe(0);
			expect(f.err.join("")).toContain("was not recorded (EACCES)");
			expect(fs.existsSync(namedRunLog)).toBe(false);
		});

		it("records a capped run in the test run store, so a kill beside it trips the peak tripwire (#5812)", async () => {
			const f = buildFixture();
			const gateLog = path.join(f.dir, "gate-runs.jsonl");
			fs.writeFileSync(
				gateLog,
				[2340, 2340, 2340, 2340, 2340]
					.map(
						(peakTreeMb) =>
							`${JSON.stringify({ at: new Date().toISOString(), repo: gateRepoName(), command: "bash test/all.sh", outcome: "pass", runS: 300, peakTreeMb })}\n`,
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
			const f = buildFixture();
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
			const f = buildFixture();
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
			const f = buildFixture();
			const gateLog = path.join(f.dir, "gate-runs.jsonl");
			fs.writeFileSync(
				gateLog,
				new Array(5)
					.fill(HealthPeak)
					.map(
						(peakTreeMb) =>
							`${JSON.stringify({ at: new Date().toISOString(), repo: gateRepoName(), command: "sh scripts/test.sh", outcome: "pass", runS: 30, peakTreeMb })}\n`,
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
			const f = buildFixture();
			main(
				["--", "pytest", "tests/test_a.py"],
				f.options({ gate: () => ({ limb: "count" }), timeoutMs: -1 }),
			);
			await tick();
			expect(f.spawned).toHaveLength(1);
		});
	});
});
