// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { pidAlive } from "./lib/arbiter-proc.js";
import { ignoreFailure } from "./lib/caught.js";
import { readText } from "./lib/file-read.js";
import { gateRepoName, isInSuite, readGatePids } from "./lib/gate-seat.js";
import { mkScratchDir } from "./lib/git-fixture.ts";
import { keptSpawn } from "./lib/kept-spawn.js";
import { noop } from "./lib/noop.js";
import { writeCwd } from "./lib/proc-fake.ts";
import {
	buildFixture,
	dirs,
	emptyRepo,
	tick,
} from "./lib/queue-run-testkit.ts";
import { BUDGET_RULE } from "./lib/refill-budget.js";
import { updateState } from "./lib/refill-state.js";
import { readRunFiles } from "./lib/run-memory.js";
import { shellQuote } from "./lib/sh-quote.mts";
import { WHOLE_SUITE_WORKERS } from "./lib/suite-bounded.js";
import { rungMb, suiteRungMb } from "./lib/suite-ladder.js";
import { SUITE_NOT_RUN_EXIT } from "./lib/suite-output.js";
import { waitUntil } from "./lib/wait-for.ts";
import { main } from "./queue-run.js";

// guess, #8615
const HELD_MS = 400;
// guess, #8615
const SHORT_GRACE_MS = 300;
const PYTEST_COST = path.resolve(__dirname, "pytest-cost.mts");

describe("queue-run.js", () => {
	describe("--gate, a commit gate's seat in the whole-suite slot (#5274)", () => {
		const parentOf = (pid: number) => (pid > 10 ? pid - 10 : 0);
		const emptyTree = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
		const gateRun = ["--gate", "--tree", emptyTree, "--", "bash test/all.sh"];
		const gateOptions = (
			f: ReturnType<typeof buildFixture>,
			extra: object = {},
		) => {
			const gateLog = path.join(f.dir, "gate-runs.jsonl");
			return {
				gateLog,
				readGates: () => {
					const read = readText(gateLog);
					return read.state === "read"
						? read.data
								.split("\n")
								.filter(Boolean)
								.map((l: string) => JSON.parse(l))
						: [];
				},
				options: f.options({
					gateLog,
					gateChargeMb: 2100,
					ticket: 77,
					inSuite: () => false,
					...extra,
				}),
			};
		};

		it("joins whole, as role gate, and hands its command the seat in WFC_GATE_SEAT", async () => {
			const f = buildFixture();
			const g = gateOptions(f);
			const done = main(gateRun, g.options);
			await tick();
			const [marker] = f.readMarkers();
			const file = path.join(f.dir, marker as string);
			const record = JSON.parse(fs.readFileSync(file, "utf8"));
			expect(record).toMatchObject({
				role: "gate",
				chargeMb: 2100,
				session: "s1",
				command: "bash test/all.sh",
			});
			expect(record.part).toBeUndefined();
			expect(f.spawned[0]).toMatchObject({
				command: "sh",
				args: ["-c", "bash test/all.sh"],
			});
			expect(f.spawned[0].opts.env?.WFC_GATE_SEAT).toBe(file);
			expect(f.spawned[0].opts).toMatchObject({ detached: true });
			f.spawned[0].child.emit("spawn");
			f.spawned[0].child.emit("exit", 0, null);
			expect(await done).toBe(0);
			expect(f.readMarkers()).toEqual([]);
			expect(f.readLog()).toEqual([
				expect.objectContaining({ reason: "opened", kind: "gate" }),
			]);
			expect(g.readGates()).toEqual([
				expect.objectContaining({
					command: "bash test/all.sh",
					session: "s1",
					ticket: 77,
					outcome: "pass",
					peakTreeMb: 0,
				}),
			]);
		});

		it("records its wait and run on the monotonic clock, counting no host sleep (#5446), and its run's wall time beside it (#5471)", async () => {
			let wallMs = Date.now();
			let monoMs = 1_000_000;
			const sleep = (awakeMs: number) => {
				wallMs += 8 * 3_600_000 + awakeMs;
				monoMs += awakeMs;
			};
			vi.spyOn(Date, "now").mockImplementation(() => wallMs);
			vi.spyOn(process.hrtime, "bigint").mockImplementation(() =>
				BigInt(monoMs * 1_000_000),
			);
			try {
				const f = buildFixture();
				let denials = 1;
				const g = gateOptions(f, {
					gate: () =>
						denials-- > 0
							? {
									limb: "memory",
									mb: 100,
									rungMb: suiteRungMb(WHOLE_SUITE_WORKERS),
								}
							: false,
					sleepFn: () => {
						sleep(30_000);
						return Promise.resolve();
					},
				});
				const done = main(gateRun, g.options);
				await tick();
				expect(f.spawned).toHaveLength(1);
				f.spawned[0].child.emit("spawn");
				sleep(60_000);
				f.spawned[0].child.emit("exit", 0, null);
				expect(await done).toBe(0);
				expect(f.readLog()).toEqual([
					expect.objectContaining({ reason: "opened", waitS: 30 }),
				]);
				expect(g.readGates()).toEqual([
					expect.objectContaining({
						waitS: 30,
						runS: 60,
						wallS: 8 * 3600 + 60,
						outcome: "pass",
					}),
				]);
			} finally {
				vi.restoreAllMocks();
			}
		});

		it("takes the command by its role, never the classifier", async () => {
			const f = buildFixture();
			const g = gateOptions(f);
			main(
				["--gate", "--tree", emptyTree, "--", "npm", "run", "test"],
				g.options,
			);
			await tick();
			expect(f.spawned).toHaveLength(1);
		});

		it("is never refused at the queue's bound, keeping its place", async () => {
			const f = buildFixture();
			const g = gateOptions(f, {
				gate: () => ({
					limb: "memory",
					mb: 100,
					rungMb: suiteRungMb(WHOLE_SUITE_WORKERS),
				}),
				timeoutMs: -1,
			});
			main(gateRun, g.options);
			await tick();
			expect(f.spawned).toEqual([]);
			expect(f.err.join("")).not.toMatch(/refused/);
			expect(f.readMarkers()).toHaveLength(1);
		});

		it("prints its place on joining and each time it changes", async () => {
			const f = buildFixture();
			const holder = path.join(f.dir, "wfc-suite-queue-20.json");
			fs.writeFileSync(
				holder,
				JSON.stringify({
					pid: 20,
					at: 0,
					spawned: true,
					role: "gate",
					repo: "design-vault",
					session: "s9",
					command: "bash test/all.sh",
				}),
			);
			let polls = 0;
			const g = gateOptions(f, {
				alive: () => true,
				gate: () => ({ limb: "count" }),
				sleepFn: () => {
					polls += 1;
					if (polls === 2) fs.rmSync(holder);
					return polls < 4 ? Promise.resolve() : new Promise<void>(noop);
				},
			});
			main(gateRun, g.options);
			for (let i = 0; i < 6; i++) await tick();
			const places = f.err
				.join("")
				.split("\n")
				.filter((l) => l.includes("position"));
			expect(places).toHaveLength(2);
			expect(places[0]).toMatch(
				/position 2 for the whole-suite slot, held by design-vault, session s9 \(pid 20\), waited \d+s/,
			);
			expect(places[1]).toMatch(
				/position 1 for the whole-suite slot, no queued run holding it/,
			);
		});

		describe("a short gate, a part-suite on its record (#5450)", () => {
			const buildRun = (
				runS: number,
				peakTreeMb: number,
				outcome = "pass",
			) => ({
				repo: gateRepoName(),
				command: "bash test/all.sh",
				outcome,
				runS,
				peakTreeMb,
			});
			const seatBeside = async (runs: object[]) => {
				const f = buildFixture();
				fs.writeFileSync(
					path.join(f.dir, "wfc-suite-queue-20.json"),
					JSON.stringify({ pid: 20, at: 0, spawned: true }),
				);
				const peaks: number[] = [];
				const g = gateOptions(f, {
					alive: () => true,
					gate: () => ({ limb: "count" }),
					shortGate: (_climbMb: number, peakMb: number) => {
						peaks.push(peakMb);
						return null;
					},
					sleepFn: () => new Promise<void>(noop),
				});
				fs.writeFileSync(
					g.gateLog,
					runs.map((r) => `${JSON.stringify(r)}\n`).join(""),
				);
				main(gateRun, g.options);
				await tick();
				const mine = f
					.readMarkers()
					.find((m: string) => m !== "wfc-suite-queue-20.json");
				return {
					marker: JSON.parse(
						fs.readFileSync(path.join(f.dir, mine as string), "utf8"),
					),
					started: f.spawned.length === 1,
					peaks,
					f,
					g,
				};
			};
			const five = [
				buildRun(20, 120),
				buildRun(34, 189),
				buildRun(21, 90),
				buildRun(60, 150),
				buildRun(19, 80),
			];

			it("starts beside a whole suite, charged the highest of its last 5 peaks", async () => {
				const { marker, started, peaks, f, g } = await seatBeside(five);
				expect(started).toBe(true);
				expect(marker).toMatchObject({
					role: "gate",
					part: true,
					chargeMb: 189,
				});
				expect(peaks).toEqual([189]);
				f.spawned[0].child.emit("spawn");
				f.spawned[0].child.emit("exit", 0, null);
				await tick();
				expect(g.readGates().at(-1)).toMatchObject({
					outcome: "pass",
					part: true,
				});
			});

			it.each([
				["4 records", five.slice(1)],
				[
					"5 records, one with no peak read",
					[...five.slice(1), buildRun(20, 0)],
				],
				[
					"a slower run of another command",
					[...five.slice(1), { ...buildRun(20, 100), command: "other" }],
				],
			])("waits whole on %s", async (_what, runs) => {
				const { marker, started } = await seatBeside(runs);
				expect(started).toBe(false);
				expect(marker.part).toBeUndefined();
				expect(marker.chargeMb).toBe(2100);
			});

			it("waits whole on 5 records with one over 60 s, charged the highest of their peaks (#5591)", async () => {
				const { marker, started } = await seatBeside([
					...five.slice(1),
					buildRun(145, 100),
				]);
				expect(started).toBe(false);
				expect(marker.part).toBeUndefined();
				expect(marker.chargeMb).toBe(189);
			});

			it("waits whole on a gate-run record that will not read, charged its configured seat", async () => {
				const f = buildFixture();
				const gateLog = path.join(f.dir, "unreadable-gate-runs");
				fs.mkdirSync(gateLog);
				const g = gateOptions(f, {
					gateLog,
					alive: () => true,
					sleepFn: () => new Promise<void>(noop),
				});
				main(gateRun, g.options);
				await tick();
				const mine = f.readMarkers()[0] as string;
				expect(
					JSON.parse(fs.readFileSync(path.join(f.dir, mine), "utf8")),
				).toMatchObject({ role: "gate", chargeMb: 2100 });
				expect(f.err.join("")).toMatch(
					/would not read; this gate waits for the whole-suite slot, charged its configured or default seat/,
				);
			});

			it("leaves a `ceiling` outcome out of the 5", async () => {
				const { marker, started } = await seatBeside([
					...five.slice(0, 4),
					buildRun(840, 3000, "ceiling"),
					five[4] as object,
				]);
				expect(started).toBe(true);
				expect(marker.chargeMb).toBe(189);
			});
		});

		describe("a gate off the short seat, on the ladder (#6040)", () => {
			// measured, #6040: peaks 368-549 MB (the middle three fill in), runs 80-113 s under load
			const peaks = [368, 549, 410, 455, 502];
			const HealthPeak = Math.max(...peaks);
			const slowRuns = peaks.map((peakTreeMb) => ({
				repo: gateRepoName(),
				command: "bash test/all.sh",
				outcome: "pass",
				runS: 95,
				peakTreeMb,
			}));
			const laddered = (f: ReturnType<typeof buildFixture>, extra: object) => {
				const caps: unknown[] = [];
				const g = gateOptions(f, {
					gate: undefined,
					gateRead: (
						_c: string,
						_w: unknown,
						_m: number,
						reads: { capMb?: number; onAdmission?: (a: object) => void },
					) => {
						caps.push(reads.capMb);
						reads.onAdmission?.({
							mode: "ladder",
							cause: "unsized",
							rungMb:
								reads.capMb === undefined
									? suiteRungMb(WHOLE_SUITE_WORKERS)
									: rungMb(reads.capMb),
							climbMb: 0,
							...(reads.capMb === undefined ? {} : { capMb: reads.capMb }),
						});
						return null;
					},
					...extra,
				});
				return { g, caps };
			};

			it("is charged no more than its repo's measured whole-run peak, its exit row and run record carrying the cap", async () => {
				const f = buildFixture();
				const runStore = path.join(f.dir, "runs");
				const { g, caps } = laddered(f, { runStore });
				fs.writeFileSync(
					g.gateLog,
					slowRuns.map((r) => `${JSON.stringify(r)}\n`).join(""),
				);
				const done = main(gateRun, g.options);
				await tick();
				expect(caps).toEqual([HealthPeak]);
				const child = f.spawned[0].child;
				child.emit("spawn");
				expect(readRunFiles(runStore).runs).toEqual([
					expect.objectContaining({
						kind: "whole",
						mode: "ladder",
						admission: expect.objectContaining({ capMb: HealthPeak }),
					}),
				]);
				child.emit("exit", 0, null);
				expect(await done).toBe(0);
				expect(readRunFiles(runStore).runs[0].endedAt).toEqual(
					expect.any(String),
				);
				expect(f.readLog()).toEqual([
					expect.objectContaining({
						reason: "opened",
						kind: "gate",
						admission: expect.objectContaining({ capMb: HealthPeak }),
					}),
				]);
			});

			it("keeps the uncapped rung, and records no capped run, where the gate-run record will not read", async () => {
				const f = buildFixture();
				const gateLog = path.join(f.dir, "unreadable-gate-runs");
				fs.mkdirSync(gateLog);
				const runStore = path.join(f.dir, "runs");
				const { g, caps } = laddered(f, { gateLog, runStore });
				const done = main(gateRun, g.options);
				await tick();
				expect(caps).toEqual([undefined]);
				f.spawned[0].child.emit("spawn");
				f.spawned[0].child.emit("exit", 0, null);
				expect(await done).toBe(0);
				expect(readRunFiles(runStore).runs).toEqual([]);
				expect(f.err.join("")).toMatch(
					/would not read; .* and on the ladder its rung uncapped/,
				);
			});
		});

		it("kills its command at the suite ceiling and reads red", async () => {
			const f = buildFixture();
			const fired: (() => void)[] = [];
			const g = gateOptions(f, {
				schedule: (onCeiling: () => void) => {
					fired.push(onCeiling);
					return () => fired.length;
				},
			});
			const done = main(gateRun, g.options);
			await tick();
			f.spawned[0].child.emit("spawn");
			for (const fire of fired) fire();
			f.spawned[0].child.emit("exit", null, "SIGKILL");
			expect(await done).toBe(1);
			expect(f.err.join("")).toMatch(/SUITE CEILING/);
			expect(g.readGates()).toEqual([
				expect.objectContaining({ outcome: "ceiling" }),
			]);
		});

		describe("a real command killed at the suite ceiling or by a signal", () => {
			const started: number[] = [];
			afterEach(() => {
				vi.restoreAllMocks();
				for (const pid of started.splice(0))
					ignoreFailure(() => process.kill(pid, "SIGKILL"));
			});

			const buildShell = (script: string) => `sh -c ${shellQuote(script)}`;
			const buildSleeper = (file: string) =>
				buildShell(`echo $$ > ${shellQuote(file)}; exec sleep 300`);
			const buildOwnGroup = (command: string) =>
				`${shellQuote(process.execPath)} ${shellQuote(PYTEST_COST)} ${command}`;
			const awaitStarted = async (what: string, file: string) => {
				const pid = await waitUntil(`${what} to start`, () => {
					const read = readText(file);
					const written = read.state === "read" ? Number(read.data) : 0;
					if (written === 0) throw new Error(`no pid in ${file}`);
					return written;
				});
				started.push(pid);
				return pid;
			};
			const waitGone = (what: string, pid: number) =>
				waitUntil(`${what} to be gone`, () => !pidAlive(pid));

			const startGate = (
				buildCommand: (dir: string) => string,
				extra: object = {},
			) => {
				const f = buildFixture();
				vi.stubEnv("TMPDIR", f.dir);
				let fire: () => void = noop;
				const g = gateOptions(f, {
					spawnFn: undefined,
					schedule: (onCeiling: () => void) => {
						fire = onCeiling;
						return noop;
					},
					...extra,
				});
				const done = main(
					["--gate", "--tree", emptyTree, "--", buildCommand(f.dir)],
					g.options,
				);
				return { f, g, done, fire: () => fire() };
			};

			it("ends a child pytest-cost.mts put in its own group, and one a group deeper, but no process outside the gate (#8395)", async () => {
				const outsider = keptSpawn("signal").spawn("sleep", ["300"], {
					detached: true,
					stdio: "ignore",
				});
				started.push(outsider.pid as number);
				const { f, g, done, fire } = startGate(
					(dir) =>
						`${buildOwnGroup(buildSleeper(path.join(dir, "one")))} & ${buildOwnGroup(buildOwnGroup(buildSleeper(path.join(dir, "two"))))} & wait`,
				);
				const one = await awaitStarted("the child", path.join(f.dir, "one"));
				const two = await awaitStarted("the deeper", path.join(f.dir, "two"));
				fire();
				expect(await done).toBe(1);
				await waitGone("the child", one);
				await waitGone("the deeper child", two);
				expect(pidAlive(outsider.pid as number)).toBe(true);
				expect(f.err.join("")).toMatch(/SUITE CEILING/);
				expect(f.err.join("")).not.toMatch(/could not be killed|not swept/);
				expect(g.readGates()).toEqual([
					expect.objectContaining({ outcome: "ceiling" }),
				]);
			});

			it("ends a process whose parent had already exited in a group of its own (#8395)", async () => {
				const { f, done, fire } = startGate((dir) =>
					buildOwnGroup(
						buildShell(
							`(${buildSleeper(path.join(dir, "one"))} &); exec sleep 300`,
						),
					),
				);
				const orphan = await awaitStarted(
					"the orphan",
					path.join(f.dir, "one"),
				);
				fire();
				expect(await done).toBe(1);
				await waitGone("the orphan", orphan);
			});

			it("still kills the group, saying the descendants were not swept, where the process table will not read (#8395)", async () => {
				const { f, done, fire } = startGate(
					(dir) => `${buildSleeper(path.join(dir, "one"))}; true`,
				);
				const one = await awaitStarted("the child", path.join(f.dir, "one"));
				vi.stubEnv("WFC_PROC", path.join(f.dir, "no-proc"));
				fire();
				expect(await done).toBe(1);
				await waitGone("the child", one);
				expect(f.err.join("")).toMatch(/descendants were not swept/);
			});

			it("names a descendant it could not kill, and still kills the rest (#8395)", async () => {
				const { f, done, fire } = startGate(
					(dir) =>
						`${buildOwnGroup(buildSleeper(path.join(dir, "one")))} & ${buildOwnGroup(buildSleeper(path.join(dir, "two")))} & wait`,
				);
				const one = await awaitStarted("the first", path.join(f.dir, "one"));
				const two = await awaitStarted("the second", path.join(f.dir, "two"));
				const kill = process.kill.bind(process);
				// #8395
				vi.spyOn(process, "kill").mockImplementation((pid, signal) => {
					if (Math.abs(pid) === one && signal === "SIGKILL")
						throw new Error("EPERM");
					return kill(pid, signal);
				});
				fire();
				expect(await done).toBe(1);
				await waitGone("the second", two);
				expect(f.err.join("")).toContain(
					`a process of the gate could not be killed (pid ${one}: EPERM)`,
				);
			});

			it("leaves no process of a compound command once SIGTERM has ended the run (#8615)", async () => {
				const { f, g, done } = startGate(
					(dir) => `${buildSleeper(path.join(dir, "one"))} && true`,
				);
				const one = await awaitStarted("the child", path.join(f.dir, "one"));
				f.signals.emit("SIGTERM");
				expect(await done).toBe(143);
				expect(pidAlive(one)).toBe(false);
				expect(f.readMarkers()).toEqual([]);
				expect(g.readGates()).toEqual([
					expect.objectContaining({ outcome: "killed" }),
				]);
			});

			it("keeps the seat while a signalled child cleans up, and lets it finish (#8615)", async () => {
				const { f, done } = startGate(
					(dir) =>
						`cd ${shellQuote(dir)} && ${buildShell("exec 2>/dev/null; trap 'until [ -e may ]; do sleep 0.05; done; echo 1 > cleaned; exit' TERM; echo $$ > one; while :; do sleep 0.05; done")} && true`,
				);
				const one = await awaitStarted("the child", path.join(f.dir, "one"));
				f.signals.emit("SIGTERM");
				const pause = new Promise((r) => setTimeout(r, HELD_MS, "held"));
				expect(await Promise.race([done, pause])).toBe("held");
				expect(f.readMarkers()).toHaveLength(1);
				fs.writeFileSync(path.join(f.dir, "may"), "");
				expect(await done).toBe(143);
				expect(pidAlive(one)).toBe(false);
				expect(fs.existsSync(path.join(f.dir, "cleaned"))).toBe(true);
			});

			it("kills what outlives the signal's grace, one in its own group included (#8615)", async () => {
				const buildDeaf = (file: string) =>
					buildShell(
						`trap '' TERM; echo $$ > ${shellQuote(file)}; exec sleep 300`,
					);
				const { f, done } = startGate(
					(dir) =>
						`${buildDeaf(path.join(dir, "one"))} & setsid ${buildDeaf(path.join(dir, "two"))} & wait`,
					{ signalGraceMs: SHORT_GRACE_MS },
				);
				const one = await awaitStarted("the deaf", path.join(f.dir, "one"));
				const two = await awaitStarted("the apart", path.join(f.dir, "two"));
				f.signals.emit("SIGTERM");
				expect(await done).toBe(143);
				expect([one, two].map(pidAlive)).toEqual([false, false]);
				expect(f.err.join("")).toMatch(/still running 0\.3s after SIGTERM/);
			});

			it.each([
				["the ceiling", 1],
				["a signal", 143],
			])(
				"ends a process whose parent had already exited, in a group outside the gate's tree, on %s (#8615)",
				async (by, status) => {
					const { f, done, fire } = startGate(
						(dir) =>
							`${buildShell(`setsid ${buildSleeper(path.join(dir, "one"))} & exit 0`)}; sleep 300 && true`,
						{ signalGraceMs: SHORT_GRACE_MS },
					);
					const orphan = await awaitStarted(
						"the orphan",
						path.join(f.dir, "one"),
					);
					if (by === "a signal") f.signals.emit("SIGTERM");
					else fire();
					expect(await done).toBe(status);
					await waitGone("the orphan", orphan);
				},
			);

			it("ends the group where the process table will not read (#8615)", async () => {
				const { f, done } = startGate(
					(dir) => `${buildSleeper(path.join(dir, "one"))} && true`,
				);
				const one = await awaitStarted("the child", path.join(f.dir, "one"));
				vi.stubEnv("WFC_PROC", path.join(f.dir, "no-proc"));
				f.signals.emit("SIGTERM");
				expect(await done).toBe(143);
				expect(pidAlive(one)).toBe(false);
				expect(f.err.join("")).toMatch(/process table would not read/);
			});
		});

		it.each([
			[1, null, "red", 1],
			[null, "SIGTERM", "killed", 143],
		])(
			"records an exit of %s / %s as %s",
			async (code, signal, outcome, status) => {
				const f = buildFixture();
				const g = gateOptions(f);
				const done = main(gateRun, g.options);
				await tick();
				f.spawned[0].child.emit("spawn");
				f.spawned[0].child.emit("exit", code, signal);
				expect(await done).toBe(status);
				expect(g.readGates()).toEqual([expect.objectContaining({ outcome })]);
			},
		);

		it.each([
			[1, ["s1"], true],
			[0, [], false],
			[SUITE_NOT_RUN_EXIT, [], false],
		])(
			"on an exit of %s asks for the refill loop's limits for %j, and prints them on stdout, only on a failure (#8498)",
			async (code, asked, printed) => {
				const f = buildFixture();
				const sessions: (string | null)[] = [];
				const out: string[] = [];
				const { options, readGates } = gateOptions(f, {
					stdout: { write: (s: string) => out.push(s) },
					budgetNotice: (session: string | null) => {
						sessions.push(session);
						return `after ${readGates().length} recorded, 1 of 4`;
					},
				});
				const done = main(gateRun, options);
				await tick();
				f.spawned[0].child.emit("spawn");
				f.spawned[0].child.emit("exit", code, null);
				expect(await done).toBe(code);
				expect(sessions).toEqual(asked);
				expect(out.join("").includes("after 1 recorded, 1 of 4")).toBe(printed);
			},
		);

		it("prints the refill loop's limits, off its own state file, on a failed run of a session it launched (#8498)", async () => {
			const f = buildFixture();
			const refill = path.join(f.dir, "refill");
			fs.mkdirSync(refill);
			vi.stubEnv("WFC_REFILL_DIR", refill);
			updateState(
				(s) => ({
					...s,
					launches: [
						{
							root: f.dir,
							issues: [77],
							prompt: "/implement 77",
							seat: path.join(f.dir, "seat"),
							jobId: "job77",
							sessionId: "s1",
							launchedAt: Date.now() - 60_000,
							finishedAt: null,
						},
					],
				}),
				noop,
			);
			const out: string[] = [];
			const { options } = gateOptions(f, {
				stdout: { write: (s: string) => out.push(s) },
			});
			const done = main(gateRun, options);
			await tick();
			f.spawned[0].child.emit("spawn");
			f.spawned[0].child.emit("exit", 1, null);
			expect(await done).toBe(1);
			expect(out.join("")).toContain(
				`parks it at ${BUDGET_RULE.streakLimit} failed whole-suite gate runs in a row, or ${BUDGET_RULE.backstopRuns} whole-suite gate runs in all`,
			);
		});

		it("closes a failed run with its own exit where the refill loop's limits throw (#8498)", async () => {
			const f = buildFixture();
			const out: string[] = [];
			const { options } = gateOptions(f, {
				stdout: { write: (s: string) => out.push(s) },
				budgetNotice: () => {
					throw new Error("no state");
				},
			});
			const done = main(gateRun, options);
			await tick();
			f.spawned[0].child.emit("spawn");
			f.spawned[0].child.emit("exit", 1, null);
			expect(await done).toBe(1);
			expect(out.join("")).toMatch(/would not read \(no state\)/);
		});

		it("records an exit of 75, refused before its suite ran, as not-run, passing the 75 on (#6051)", async () => {
			const f = buildFixture();
			const g = gateOptions(f);
			const done = main(gateRun, g.options);
			await tick();
			f.spawned[0].child.emit("spawn");
			f.spawned[0].child.emit("exit", SUITE_NOT_RUN_EXIT, null);
			expect(await done).toBe(SUITE_NOT_RUN_EXIT);
			expect(g.readGates()).toEqual([
				expect.objectContaining({ outcome: "not-run" }),
			]);
		});

		it("records its tree's PSS peak, sampled from spawn", async () => {
			const f = buildFixture();
			const samples = [300 * 1024, 900 * 1024, 500 * 1024];
			const g = gateOptions(f, {
				treeSample: () => ({ kb: samples.shift() ?? 0, pids: [] }),
				sampleMs: 1,
			});
			const done = main(gateRun, g.options);
			await tick();
			Object.assign(f.spawned[0].child, { pid: 1 });
			f.spawned[0].child.emit("spawn");
			await waitUntil("the samples to drain", () =>
				expect(samples).toHaveLength(0),
			);
			f.spawned[0].child.emit("exit", 0, null);
			await done;
			expect(g.readGates()[0].peakTreeMb).toBe(900);
			expect(f.err.join("")).not.toMatch(/would not read/);
		});

		it("names its unread tree samples, its recorded peak a floor", async () => {
			const f = buildFixture();
			let reads = 0;
			const g = gateOptions(f, {
				treeSample: () => {
					reads += 1;
					throw new Error("EACCES");
				},
				sampleMs: 1,
			});
			const done = main(gateRun, g.options);
			await tick();
			Object.assign(f.spawned[0].child, { pid: 1 });
			f.spawned[0].child.emit("spawn");
			await waitUntil("a second tree sample", () =>
				expect(reads).toBeGreaterThan(1),
			);
			f.spawned[0].child.emit("exit", 0, null);
			await done;
			expect(g.readGates()[0].peakTreeMb).toBe(0);
			expect(f.err.join("")).toMatch(
				/tree samples would not read \(EACCES\), so its recorded peakTreeMb is a floor/,
			);
		});

		it("records each tree sample's pids on the seat's pid record, ended on exit (#5269)", async () => {
			const f = buildFixture();
			const gatePidsDir = path.join(f.dir, "run-memory");
			let reads = 0;
			const g = gateOptions(f, {
				gatePidsDir,
				treeSample: () => {
					reads += 1;
					return { kb: 0, pids: [1, 50 + reads] };
				},
				sampleMs: 1,
			});
			const done = main(gateRun, g.options);
			await tick();
			Object.assign(f.spawned[0].child, { pid: 1 });
			f.spawned[0].child.emit("spawn");
			await waitUntil("a second tree sample", () =>
				expect(reads).toBeGreaterThan(1),
			);
			f.spawned[0].child.emit("exit", 0, null);
			await done;
			const { seats } = readGatePids(gatePidsDir);
			expect(seats).toEqual([
				expect.objectContaining({
					command: "bash test/all.sh",
					session: "s1",
					sampleMs: 1,
					endedAt: expect.any(String),
				}),
			]);
			expect(Object.keys(seats[0].seenAt)).toEqual(
				expect.arrayContaining(["1", "51", "52"]),
			);
		});

		it("runs a launch inside a gate seat's tree at once, in the seat's slot", async () => {
			const f = buildFixture();
			const outer = path.join(f.dir, "wfc-suite-queue-20.json");
			fs.writeFileSync(
				outer,
				JSON.stringify({ pid: 20, at: 0, role: "gate", spawned: true }),
			);
			const done = main(
				["--", "node", "--test", "a.test.js"],
				f.options({
					env: { WFC_GATE_SEAT: outer },
					pid: 40,
					parentOf: (pid: number) => (pid > 10 ? pid - 10 : 1),
					alive: () => true,
					gate: () => ({ limb: "count" }),
				}),
			);
			await tick();
			expect(f.spawned).toHaveLength(1);
			expect(f.readMarkers()).toEqual(["wfc-suite-queue-20.json"]);
			f.spawned[0].child.emit("exit", 0, null);
			expect(await done).toBe(0);
		});

		it("runs a --gate launch inside a gate seat's tree as the one shell string a gate's command is", async () => {
			const f = buildFixture();
			const outer = path.join(f.dir, "wfc-suite-queue-20.json");
			fs.writeFileSync(
				outer,
				JSON.stringify({ pid: 20, at: 0, role: "gate", spawned: true }),
			);
			const done = main(
				["--gate", "--tree", emptyTree, "--", "sh stub.sh"],
				f.options({
					env: { WFC_GATE_SEAT: outer },
					pid: 40,
					parentOf: (pid: number) => (pid > 10 ? pid - 10 : 1),
					alive: () => true,
					gate: () => ({ limb: "count" }),
				}),
			);
			await tick();
			expect(f.spawned.map((s) => [s.command, s.args])).toEqual([
				["sh", ["-c", "sh stub.sh"]],
			]);
			f.spawned[0].child.emit("exit", 0, null);
			expect(await done).toBe(0);
		});

		it("runs at once inside a running suite's tree, joining no queue, and is still recorded", async () => {
			const f = buildFixture();
			const g = gateOptions(f, {
				inSuite: () => true,
				gate: () => ({ limb: "count" }),
			});
			const done = main(gateRun, g.options);
			await tick();
			expect(f.readMarkers()).toEqual([]);
			expect(f.spawned).toHaveLength(1);
			f.spawned[0].child.emit("spawn");
			f.spawned[0].child.emit("exit", 0, null);
			expect(await done).toBe(0);
			expect(g.readGates()).toEqual([
				expect.objectContaining({ outcome: "pass", waitS: 0 }),
			]);
		});

		it("reads a suite runner among its ancestors as inside a suite", () => {
			const args: Record<number, string> = {
				30: "sh -c bash test/all.sh",
				20: "node /x/node_modules/.bin/vitest run",
				10: "bash",
			};
			const argsOf = (pid: number) => args[pid] ?? "";
			expect(isInSuite({ pid: 40, parentOf, argsOf })).toBe(true);
			args[20] = "node scripts/commit-paths.js -m x -- a";
			expect(isInSuite({ pid: 40, parentOf, argsOf })).toBe(false);
			args[20] = "python3 -m pytest scripts";
			expect(isInSuite({ pid: 40, parentOf, argsOf })).toBe(true);
			args[20] = "sh scripts/test.sh";
			const runnersOf = () => ["scripts/test.sh"];
			expect(isInSuite({ pid: 40, parentOf, argsOf, runnersOf })).toBe(true);
		});

		it("reads each runner ancestor's declared suiteRunners off that ancestor, not the host (#5303)", () => {
			const args: Record<number, string> = {
				30: "sh -c bash test/all.sh",
				20: "node scripts/run-all.js",
			};
			const asked: number[] = [];
			const runnersOf = (pid: number) => {
				asked.push(pid);
				return pid === 20 ? ["scripts/run-all.js"] : [];
			};
			const argsOf = (pid: number) => args[pid] ?? "";
			expect(isInSuite({ pid: 40, parentOf, argsOf, runnersOf })).toBe(true);
			expect(asked).toEqual([20]);
			expect(
				isInSuite({ pid: 40, parentOf, argsOf, runnersOf: () => [] }),
			).toBe(false);
		});

		describe("off the real /proc and config reads (#5303)", () => {
			const world = () => {
				const base = mkScratchDir("gate-ancestor-");
				dirs.push(base);
				const repo = (name: string, config: object) => {
					const root = emptyRepo.instantiate(path.join(base, name));
					fs.mkdirSync(path.join(root, ".claude"), { recursive: true });
					fs.writeFileSync(
						path.join(root, ".claude", "workflow-core.json"),
						JSON.stringify({ contract: 1, ...config }),
					);
					return root;
				};
				const host = repo("host", { suiteRunners: ["scripts/run-all.js"] });
				const fixtureRepo = repo("fixture", {});
				const proc = path.join(base, "proc");
				const processAt = (pid: number, argv: string[], cwd: string) => {
					fs.mkdirSync(path.join(proc, String(pid)), { recursive: true });
					fs.writeFileSync(
						path.join(proc, String(pid), "cmdline"),
						`${argv.join("\0")}\0`,
					);
					writeCwd(proc, String(pid), cwd);
				};
				processAt(30, ["sh", "-c", "bash test/all.sh"], fixtureRepo);
				processAt(10, ["bash"], host);
				vi.stubEnv("WFC_PROC", proc);
				vi.stubEnv("CLAUDE_PROJECT_DIR", fixtureRepo);
				return { host, fixtureRepo, processAt };
			};

			it("takes no seat under the host's declared runner, the commit in another repo", async () => {
				const w = world();
				w.processAt(20, ["node", "scripts/run-all.js"], w.host);
				const f = buildFixture();
				const g = gateOptions(f, {
					inSuite: undefined,
					pid: 40,
					parentOf,
					gate: () => ({ limb: "count" }),
				});
				const done = main(gateRun, g.options);
				await tick();
				expect(f.readMarkers()).toEqual([]);
				expect(f.spawned).toHaveLength(1);
				f.spawned[0].child.emit("spawn");
				f.spawned[0].child.emit("exit", 0, null);
				expect(await done).toBe(0);
			});

			it("reads a runner whose checkout or config will not read as no suite, so its gate takes a seat (#5303)", () => {
				const w = world();
				const loose = mkScratchDir("gate-loose-");
				dirs.push(loose);
				w.processAt(20, ["node", "scripts/run-all.js"], w.host);
				expect(isInSuite({ pid: 40, parentOf })).toBe(true);
				w.processAt(20, ["node", "scripts/run-all.js"], loose);
				expect(isInSuite({ pid: 40, parentOf })).toBe(false);
				fs.writeFileSync(
					path.join(w.host, ".claude", "workflow-core.json"),
					"{ torn",
				);
				w.processAt(20, ["node", "scripts/run-all.js"], w.host);
				expect(isInSuite({ pid: 40, parentOf })).toBe(false);
			});

			it("takes a seat with the gate variable set but no runner above it", async () => {
				const w = world();
				w.processAt(20, ["node", "scripts/commit-paths.js"], w.host);
				w.processAt(99, ["node", "scripts/run-all.js"], w.host);
				const f = buildFixture();
				const outer = path.join(f.dir, "wfc-suite-queue-99.json");
				fs.writeFileSync(
					outer,
					JSON.stringify({ pid: 99, at: 0, role: "gate", spawned: true }),
				);
				const g = gateOptions(f, {
					inSuite: undefined,
					env: { WFC_GATE_SEAT: outer },
					pid: 40,
					parentOf,
					alive: () => true,
					gate: () => ({ limb: "count" }),
				});
				main(gateRun, g.options);
				await tick();
				expect(f.spawned).toHaveLength(0);
				expect(f.readMarkers()).toContain("wfc-suite-queue-40.json");
			});
		});

		it("records the tree it tested, and the selection its command wrote (#5448)", async () => {
			const f = buildFixture();
			const g = gateOptions(f);
			const done = main(gateRun, g.options);
			await tick();
			const file = f.spawned[0].opts.env?.WFC_GATE_SELECTION as string;
			fs.writeFileSync(file, "\n  12 of 40  \nignored\n");
			f.spawned[0].child.emit("spawn");
			f.spawned[0].child.emit("exit", 0, null);
			expect(await done).toBe(0);
			expect(g.readGates()).toEqual([
				expect.objectContaining({ tree: emptyTree, selection: "12 of 40" }),
			]);
			expect(fs.existsSync(path.dirname(file))).toBe(false);
		});

		it("leaves the selection absent where its command wrote none (#5448)", async () => {
			const f = buildFixture();
			const g = gateOptions(f);
			const done = main(gateRun, g.options);
			await tick();
			f.spawned[0].child.emit("spawn");
			f.spawned[0].child.emit("exit", 1, null);
			expect(await done).toBe(1);
			const [run] = g.readGates();
			expect(run).toMatchObject({ tree: emptyTree, outcome: "red" });
			expect(run).not.toHaveProperty("selection");
		});

		it("refuses --gate without --tree, --tree without --gate, and a --tree no sha (#5448)", async () => {
			const refusal = async (argv: string[]) => {
				const f = buildFixture();
				const code = await main(argv, f.options());
				expect(f.spawned).toHaveLength(0);
				return { code, err: f.err.join("") };
			};
			const together = /--gate and --tree go together/;
			expect(await refusal(["--gate", "--", "bash test/all.sh"])).toEqual({
				code: 2,
				err: expect.stringMatching(together),
			});
			expect(
				await refusal(["--seat", "--tree", emptyTree, "--", "sh", "-c", "x"]),
			).toEqual({ code: 2, err: expect.stringMatching(together) });
			expect(await refusal(["--gate", "--tree", "", "--", "sh x"])).toEqual({
				code: 2,
				err: expect.stringMatching(/--tree takes a git tree's sha/),
			});
		});

		it("refuses --gate beside another slot flag", async () => {
			const f = buildFixture();
			expect(
				await main(["--gate", "--seat", "--", "sh", "-c", "x"], f.options()),
			).toBe(2);
			expect(f.err.join("")).toMatch(/give one/);
		});
	});
});
