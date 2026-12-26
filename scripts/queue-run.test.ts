// @vitest-environment node

import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { keptSpawn } from "./lib/kept-spawn.js";
import { chargeMb as launchChargeMb } from "./lib/launch-charge.js";
import { noop } from "./lib/noop.js";
import { writePsStub } from "./lib/ps-stub.ts";
import {
	buildColdTsc,
	buildFixture,
	emptyRepo,
	type FakeChild,
	TSC_PEAK_MB,
	tick,
} from "./lib/queue-run-testkit.ts";
import { runInProcessAsync } from "./lib/run-in-process.js";
import { rungMb } from "./lib/suite-ladder.js";
import { SUITE_NOT_RUN_EXIT } from "./lib/suite-output.js";
import { readStartTimeOf } from "./lib/suite-queue.js";
import { readTscPeaks } from "./lib/tsc-charge.mts";
import { managerAnswersOnce } from "./lib/user-scope.js";
import { main } from "./queue-run.js";

const TSC7_PEAK_MB = launchChargeMb({ kind: "tsc", major: 7 });

const TSC7_WARM_MB = launchChargeMb({ kind: "tsc", major: 7, warm: true });

const WARM_TSC = {
	major: 7,
	warm: true,
	chargeMb: TSC7_WARM_MB,
	capMb: TSC7_WARM_MB,
	coldMb: TSC7_PEAK_MB,
};

const tscRung = rungMb(TSC_PEAK_MB);

const PROGRAM = path.resolve(__dirname, "queue-run.js");

describe("queue-run.js", () => {
	it("runs the command once the gate opens, holding its marker until it exits", async () => {
		const f = buildFixture();
		const done = main(["--", "node", "--test", "a.test.js"], f.options());
		await tick();
		expect(f.spawned).toHaveLength(1);
		expect(f.spawned[0]).toMatchObject({
			command: "node",
			args: ["--test", "a.test.js"],
		});
		const [marker] = f.readMarkers();
		const read = () =>
			JSON.parse(fs.readFileSync(path.join(f.dir, marker as string), "utf8"));
		f.spawned[0].child.emit("spawn");
		expect(read().spawned).toBe(true);
		f.spawned[0].child.emit("exit", 3, null);
		expect(await done).toBe(3);
		expect(f.readMarkers()).toEqual([]);
		expect(f.readLog()).toEqual([
			expect.objectContaining({
				reason: "opened",
				kind: "other",
				session: "s1",
				empty: false,
			}),
		]);
	});

	it("stamps its marker with its session, the place the per-session cap counts (#5595)", async () => {
		vi.stubEnv("WFC_LANDER_RUN", "");
		const f = buildFixture();
		const done = main(["--", "node", "--test", "a.test.js"], f.options());
		await tick();
		const [marker] = f.readMarkers();
		const { session } = JSON.parse(
			fs.readFileSync(path.join(f.dir, marker as string), "utf8"),
		);
		f.spawned[0]?.child.emit("exit", 0, null);
		await done;
		expect(session).toBe("s1");
	});

	it("stamps its marker with its runner's measured peak (#4648)", async () => {
		const f = buildFixture();
		const chargeOf = async (words: string[]) => {
			const done = main(["--", ...words], f.options());
			await tick();
			const [marker] = f.readMarkers();
			const { chargeMb } = JSON.parse(
				fs.readFileSync(path.join(f.dir, marker as string), "utf8"),
			);
			f.spawned.at(-1)?.child.emit("exit", 0, null);
			await done;
			return chargeMb;
		};
		expect(await chargeOf(["env", "CI=1", "pytest", "-n", "4"])).toBe(
			launchChargeMb({ kind: "pytest", workers: 4 }),
		);
		expect(await chargeOf(["node", "--test", "a.test.js"])).toBe(
			launchChargeMb({ kind: "node-test" }),
		);
		expect(await chargeOf(["python3", "scripts/x.test.py"])).toBe(
			launchChargeMb({ kind: "pytest", workers: 0 }),
		);
	});

	it("puts on its exit line the older part-suites its turn passed (#3115)", async () => {
		const f = buildFixture();
		const older = path.join(f.dir, "wfc-suite-queue-1.json");
		fs.writeFileSync(
			older,
			JSON.stringify({
				pid: 1,
				at: Date.now() - 1000,
				part: true,
				memoryHeld: true,
			}),
		);
		const { turn: _injected, ...options } = f.options({ alive: () => true });
		const done = main(["--seat", "--", "node", "mutate.js"], options);
		await tick();
		f.spawned[0].child.emit("exit", 0, null);
		expect(await done).toBe(0);
		expect(f.readLog()).toEqual([
			expect.objectContaining({ reason: "opened", kind: "seat", passed: 1 }),
		]);
	});

	it("passes a signal to a running command and takes its exit", async () => {
		const f = buildFixture();
		const done = main(["--", "pytest"], f.options());
		await tick();
		f.signals.emit("SIGTERM");
		expect(f.spawned[0].child.killed).toEqual(["SIGTERM"]);
		f.spawned[0].child.emit("exit", null, "SIGTERM");
		expect(await done).toBe(143);
		expect(f.readMarkers()).toEqual([]);
	});

	it.each([
		{
			held: "memory rung",
			denial: { limb: "memory", mb: 900, rungMb: 3250 },
			turn: (): boolean => true,
			limb: "memory",
			line: /gate still denies on memory/,
		},
		{
			held: "count cap",
			denial: { limb: "count" },
			turn: (): boolean => true,
			limb: "count",
			line: /count cap .*wait bound — refused, not run/,
		},
		{
			held: "closed turn",
			denial: null,
			turn: (): boolean => false,
			limb: "turn",
			line: /turn still closed .*wait bound — refused, not run/,
		},
	])(
		"refuses a wait the $held holds at the timeout, spawning nothing",
		async ({ denial, turn, limb, line }) => {
			const f = buildFixture();
			const said: string[] = [];
			const code = await main(
				["--", "pytest"],
				f.options({
					gate: () => denial,
					turn,
					timeoutMs: -1,
					out: { write: (s: string) => said.push(s) },
				}),
			);
			expect(code).not.toBe(0);
			expect(f.spawned).toEqual([]);
			expect(f.readMarkers()).toEqual([]);
			expect(f.readLog()).toEqual([
				expect.objectContaining({ reason: "refused", limb }),
			]);
			expect(said.join("")).toMatch(line);
		},
	);

	it("leaves the queue and logs `killed` when a signal ends the wait", async () => {
		const f = buildFixture();
		const exits: number[] = [];
		main(
			["--", "pytest"],
			f.options({ gate: () => true, exit: (c: number) => exits.push(c) }),
		);
		await tick();
		f.signals.emit("SIGINT");
		expect(exits).toEqual([130]);
		expect(f.readMarkers()).toEqual([]);
		expect(f.spawned).toEqual([]);
		expect(f.readLog()).toEqual([
			expect.objectContaining({
				reason: "killed",
				kind: "other",
				signal: "SIGINT",
			}),
		]);
	});

	it("leaves a signal after its command exits to the process, never exiting on it", async () => {
		const f = buildFixture();
		const exits: number[] = [];
		const done = main(
			["--", "pytest"],
			f.options({ exit: (c: number) => exits.push(c) }),
		);
		await tick();
		f.spawned[0].child.emit("exit", 0, null);
		expect(await done).toBe(0);
		f.signals.emit("SIGTERM");
		expect(exits).toEqual([]);
	});

	it("exits 127 where the command will not start", async () => {
		const f = buildFixture();
		const done = main(["--", "pytest"], f.options());
		await tick();
		f.spawned[0].child.emit("error", new Error("spawn pytest ENOENT"));
		expect(await done).toBe(127);
		expect(f.err.join("")).toMatch(/pytest would not start/);
		expect(f.readMarkers()).toEqual([]);
	});

	it("takes a child's signal death as 128 + the signal's number", async () => {
		const f = buildFixture();
		const done = main(["--", "pytest"], f.options());
		await tick();
		f.spawned[0].child.emit("exit", null, "SIGKILL");
		expect(await done).toBe(137);
	});

	it.each([
		["node --test a.test.js"],
		["timeout 600 pytest -x"],
		["python3 test/check-flow.test.py"],
	])("queues %s", async (command) => {
		const f = buildFixture();
		main(["--", ...command.split(" ")], f.options());
		await tick();
		expect(f.spawned).toHaveLength(1);
	});

	it.each([
		[
			"npm run test",
			/vitest launch, whose queue is run-vitest\.js's `--queue`/,
		],
		["ls", /runs no suite the cap counts/],
		["node scripts/queue-run.js -- pytest", /already a queue-run\.js launch/],
		[
			"node scripts/queue-run.js -- npm test",
			/vitest launch, whose queue is run-vitest\.js's `--queue`/,
		],
	])("refuses %s before it queues", async (command, why) => {
		const f = buildFixture();
		expect(await main(["--", ...command.split(" ")], f.options())).toBe(2);
		expect(f.err.join("")).toMatch(why);
		expect(f.readMarkers()).toEqual([]);
		expect(f.spawned).toEqual([]);
		expect(f.readLog()).toEqual([]);
	});

	it.each(["node", "nodejs", "node --no-warnings"])(
		"refuses a queue-run.js launch behind `%s` as already queued (#8534)",
		async (launcher) => {
			const f = buildFixture();
			const command = `${launcher} scripts/queue-run.js -- pytest`;
			expect(await main(["--", ...command.split(" ")], f.options())).toBe(2);
			expect(f.err.join("")).toMatch(/already a queue-run\.js launch/);
			expect(f.spawned).toEqual([]);
		},
	);

	it("as a program, exits 2 on a refusal and names the queue to use", async () => {
		const { dir } = buildFixture();
		const r = await runInProcessAsync(PROGRAM, ["--", "npm", "run", "test"], {
			env: {
				...process.env,
				CLAUDE_PROJECT_DIR: dir,
				CLAUDE_CONFIG_DIR: path.join(dir, "config"),
			},
		});
		expect(r.status).toBe(2);
		expect(r.stderr).toMatch(/run-vitest\.js's `--queue`/);
	});

	describe("--seat, one part-suite wait for a whole mutation loop (#2918)", () => {
		it("waits once as a part-suite and hands the driver its seat", async () => {
			const f = buildFixture();
			const weights: unknown[] = [];
			const done = main(
				["--seat", "--", "python3", "mutate.py"],
				f.options({
					gate: undefined,
					gateRead: (_command: string, weight: unknown) => {
						weights.push(weight);
						return null;
					},
				}),
			);
			await tick();
			expect(weights).toEqual([{ resolvedFiles: 1, wholeSlot: false }]);
			const [marker] = f.readMarkers();
			const file = path.join(f.dir, marker);
			expect(JSON.parse(fs.readFileSync(file, "utf8"))).toMatchObject({
				part: true,
			});
			expect(f.spawned[0]).toMatchObject({
				command: "python3",
				args: ["mutate.py"],
			});
			expect(f.spawned[0].opts.env?.WFC_SUITE_SEAT).toBe(file);
			f.spawned[0].child.emit("spawn");
			f.spawned[0].child.emit("exit", 0, null);
			expect(await done).toBe(0);
			expect(f.readMarkers()).toEqual([]);
			expect(f.readLog()).toEqual([
				expect.objectContaining({ reason: "opened", kind: "seat" }),
			]);
		});

		it("runs at the bound a wait only the count cap holds, as a part-suite does", async () => {
			const f = buildFixture();
			main(
				["--seat", "--", "node", "mutate.js"],
				f.options({ gate: () => ({ limb: "count" }), timeoutMs: -1 }),
			);
			await tick();
			expect(f.spawned).toHaveLength(1);
		});

		it.each([["pytest"], ["npm run test"], ["node --test a.test.js"]])(
			"refuses %s, a suite itself, before it queues",
			async (command) => {
				const f = buildFixture();
				expect(
					await main(["--seat", "--", ...command.split(" ")], f.options()),
				).toBe(2);
				expect(f.err.join("")).toMatch(/is a suite itself/);
				expect(f.readMarkers()).toEqual([]);
				expect(f.spawned).toEqual([]);
			},
		);
	});

	describe("--tsc, the machine-wide type-check slot (#3163)", () => {
		const typecheck = ["--tsc", "--", "sh", "-c", "tsc --noEmit"];
		beforeEach(() => {
			vi.stubEnv("WFC_TSC_SLOT", undefined);
		});

		const machine = (dir: string, lines: string[], mb: number) => {
			vi.stubEnv("WFC_PS", writePsStub(dir, lines, { name: "ps-tsc" }));
			const meminfo = path.join(dir, "meminfo");
			fs.writeFileSync(meminfo, `MemAvailable:    ${mb * 1024} kB\n`);
			vi.stubEnv("WFC_MEMINFO", meminfo);
		};

		const own = (f: ReturnType<typeof buildFixture>, extra: object = {}) => {
			const { turn: _turn, gate: _gate, ...rest } = f.options(extra);
			return rest;
		};

		it("waits, visibly, while a `tsc` is running, naming its PID, then runs nothing", async () => {
			const f = buildFixture();
			machine(f.dir, ["4242 node /r/node_modules/.bin/tsc --noEmit"], 9000);
			const out: string[] = [];
			main(typecheck, own(f, { out: { write: (s: string) => out.push(s) } }));
			await tick();
			expect(f.spawned).toEqual([]);
			expect(out).toEqual([
				`queue-run.js: waiting for the type-check slot: a \`tsc\` running, a suite starting (#3203), or MemAvailable, less what running suites and browser checks have yet to draw (#3416), under its ~${tscRung} MB rung, or Windows' own free memory under what it draws (#4557)\n`,
				"queue-run.js: after 0s, held on the count cap, PID 4242\n",
			]);
		});

		it("waits, visibly, while MemAvailable is under its rung", async () => {
			const f = buildFixture();
			machine(f.dir, ["bash -l"], 1000);
			const out: string[] = [];
			main(typecheck, own(f, { out: { write: (s: string) => out.push(s) } }));
			await tick();
			expect(f.spawned).toEqual([]);
			expect(out).toEqual([
				`queue-run.js: waiting for the type-check slot: a \`tsc\` running, a suite starting (#3203), or MemAvailable, less what running suites and browser checks have yet to draw (#3416), under its ~${tscRung} MB rung, or Windows' own free memory under what it draws (#4557)\n`,
				`queue-run.js: after 0s, held on the memory rung, MemAvailable 1000 MB against ~${tscRung} MB\n`,
			]);
		});

		it("refuses at the bound a launch under its rung, naming the rung", async () => {
			const f = buildFixture();
			machine(f.dir, ["bash -l"], 1000);
			const out: string[] = [];
			const code = await main(
				typecheck,
				own(f, {
					timeoutMs: -1,
					out: { write: (s: string) => out.push(s) },
				}),
			);
			expect(code).toBe(SUITE_NOT_RUN_EXIT);
			expect(f.spawned).toEqual([]);
			expect(out.join("")).toMatch(
				new RegExp(`MemAvailable 1000 MB against the ~${tscRung} MB rung`),
			);
			expect(f.readLog()).toEqual([
				expect.objectContaining({
					reason: "refused",
					kind: "tsc",
					limb: "memory",
				}),
			]);
		});

		it("admits a lighter compiler's launch on its own rung, logging its charge (#4892)", async () => {
			const f = buildFixture();
			const lightPeakMb = TSC_PEAK_MB - 200;
			const mb = rungMb(lightPeakMb);
			expect(mb).toBeLessThan(tscRung);
			machine(f.dir, ["bash -l"], mb);
			main(typecheck, own(f, { tscLaunch: buildColdTsc(lightPeakMb, 7) }));
			await tick();
			expect(f.spawned).toHaveLength(1);
			expect(f.readLog()).toEqual([
				expect.objectContaining({
					reason: "opened",
					kind: "tsc",
					chargeMb: lightPeakMb,
				}),
			]);
		});

		it("logs whether its launch was warm, the seed table's cold count (#7297)", async () => {
			const f = buildFixture();
			machine(f.dir, ["bash -l"], 9000);
			main(typecheck, own(f, { tscLaunch: WARM_TSC }));
			await tick();
			expect(f.readLog()).toEqual([
				expect.objectContaining({ reason: "opened", kind: "tsc", warm: true }),
			]);
		});

		it("logs a killed waiter's charge, the replay's rung for it (#4921)", async () => {
			const f = buildFixture();
			const exits: number[] = [];
			machine(f.dir, ["node /r/node_modules/.bin/tsc --noEmit"], 9000);
			main(
				typecheck,
				own(f, {
					tscLaunch: buildColdTsc(TSC7_PEAK_MB, 7),
					exit: (c: number) => exits.push(c),
				}),
			);
			await tick();
			f.signals.emit("SIGINT");
			expect(exits).toEqual([130]);
			expect(f.readLog()).toEqual([
				expect.objectContaining({
					reason: "killed",
					kind: "tsc",
					chargeMb: TSC7_PEAK_MB,
				}),
			]);
		});

		it("runs two type-checks one after the other", async () => {
			const f = buildFixture();
			machine(f.dir, ["bash -l"], 9000);
			let wake: () => void = noop;
			const out: string[] = [];
			const opts = (pid: number) =>
				own(f, {
					pid,
					alive: () => true,
					sleepFn: () =>
						new Promise<void>((r) => {
							wake = r;
						}),
					out: { write: (s: string) => out.push(`${pid}: ${s}`) },
				});
			const first = main(typecheck, opts(101));
			await tick();
			expect(f.spawned).toHaveLength(1);
			f.spawned[0].child.emit("spawn");
			const second = main(typecheck, opts(102));
			await tick();
			expect(f.spawned).toHaveLength(1);
			expect(out).toEqual([
				`102: queue-run.js: waiting for the type-check slot: a \`tsc\` running, a suite starting (#3203), or MemAvailable, less what running suites and browser checks have yet to draw (#3416), under its ~${tscRung} MB rung, or Windows' own free memory under what it draws (#4557)\n`,
				"102: queue-run.js: after 0s, held on the waiters ahead, PID 101\n",
			]);
			f.spawned[0].child.emit("exit", 0, null);
			expect(await first).toBe(0);
			wake();
			await tick();
			expect(f.spawned).toHaveLength(2);
			expect(out.at(-1)).toMatch(
				/^102: queue-run\.js: gate opened after \d+s — held \d+s on the waiters ahead\n$/,
			);
			f.spawned[1].child.emit("spawn");
			f.spawned[1].child.emit("exit", 0, null);
			expect(await second).toBe(0);
		});

		it("queues apart from the suites, so a waiting suite never holds it", async () => {
			const f = buildFixture();
			machine(f.dir, ["bash -l"], 9000);
			vi.stubEnv("TMPDIR", f.dir);
			const suites = path.join(f.dir, "wfc-suite-queue");
			fs.mkdirSync(suites);
			fs.writeFileSync(
				path.join(suites, `wfc-suite-queue-${process.ppid}.json`),
				JSON.stringify({ pid: process.ppid, at: 0 }),
			);
			main(typecheck, own(f, { queueDir: undefined }));
			await tick();
			expect(f.spawned).toHaveLength(1);
			const run = `wfc-tsc-run-${process.pid}-${readStartTimeOf(process.pid)}`;
			expect(fs.readdirSync(path.join(f.dir, "wfc-tsc-queue")).sort()).toEqual([
				`wfc-suite-queue-${process.pid}.json`,
				`${run}.err`,
				`${run}.out`,
			]);
		});

		describe("nested in a `--tsc` launch's own command (#3404)", () => {
			const marker = (dir: string, pid: number) => {
				const file = path.join(dir, `wfc-suite-queue-${pid}.json`);
				fs.writeFileSync(
					file,
					JSON.stringify({ pid, at: 0, admitted: true, spawned: true }),
				);
				return file;
			};

			it("hands its command its marker in WFC_TSC_SLOT", async () => {
				const f = buildFixture();
				machine(f.dir, ["bash -l"], 9000);
				main(typecheck, own(f));
				await tick();
				expect(f.spawned[0].opts.env?.WFC_TSC_SLOT).toBe(
					path.join(f.dir, `wfc-suite-queue-${process.pid}.json`),
				);
			});

			it("runs at once where its ancestor's marker is not yet stamped spawned", async () => {
				const f = buildFixture();
				machine(f.dir, ["bash -l"], 9000);
				const outer = path.join(f.dir, "wfc-suite-queue-20.json");
				fs.writeFileSync(
					outer,
					JSON.stringify({ pid: 20, at: 0, admitted: true }),
				);
				main(
					typecheck,
					own(f, {
						env: { WFC_TSC_SLOT: outer },
						pid: 30,
						parentOf: () => 20,
						alive: () => true,
					}),
				);
				await tick();
				expect(f.spawned).toHaveLength(1);
			});

			it("runs at once, joining no queue, where an ancestor holds the slot", async () => {
				const f = buildFixture();
				machine(f.dir, ["bash -l"], 9000);
				const outer = marker(f.dir, 20);
				const code = main(
					typecheck,
					own(f, {
						env: { WFC_TSC_SLOT: outer },
						pid: 40,
						parentOf: (pid: number) => (pid > 10 ? pid - 10 : 1),
						alive: () => true,
					}),
				);
				await tick();
				expect(f.spawned).toHaveLength(1);
				expect(f.spawned[0].opts.env).toBeUndefined();
				expect(f.readMarkers()).toEqual(["wfc-suite-queue-20.json"]);
				f.spawned[0].child.emit("spawn");
				f.spawned[0].child.emit("exit", 4, null);
				expect(await code).toBe(4);
				expect(f.readMarkers()).toEqual(["wfc-suite-queue-20.json"]);
				expect(f.readLog()).toEqual([]);
			});

			it("still waits behind another session's admitted ticket its variable names", async () => {
				const f = buildFixture();
				machine(f.dir, ["bash -l"], 9000);
				const other = marker(f.dir, 999_999);
				main(
					typecheck,
					own(f, { env: { WFC_TSC_SLOT: other }, alive: () => true }),
				);
				await tick();
				expect(f.spawned).toEqual([]);
				expect(f.readMarkers()).toHaveLength(2);
			});

			it("as a program, runs `queue-run.js --tsc` inside its own command once and exits", () => {
				const f = buildFixture();
				const host = emptyRepo.instantiate(path.join(f.dir, "host"));
				machine(f.dir, ["bash -l"], 9000);
				const inner = `node ${PROGRAM} --tsc -- node -e "process.exit(7)"`;
				const { WFC_TSC_SLOT: _held, ...env } = process.env;
				const r = keptSpawn("concurrent").spawnSync(
					"node",
					[PROGRAM, "--tsc", "--", "sh", "-c", inner],
					{
						encoding: "utf8",
						// #1776 measured ~0.5 s a pass
						timeout: 20_000,
						env: {
							...env,
							TMPDIR: f.dir,
							CLAUDE_PROJECT_DIR: host,
							CLAUDE_CONFIG_DIR: path.join(f.dir, "config"),
						},
					},
				);
				expect(r.status).toBe(7);
				expect(fs.readdirSync(path.join(f.dir, "wfc-tsc-queue"))).toEqual([]);
				const logged =
					readTscPeaks(path.join(host, ".claude/tmp/markers/.tsc-peaks.jsonl"))
						?.rows ?? [];
				expect(logged).toHaveLength(
					managerAnswersOnce() && !/peak would not read/.test(r.stderr) ? 1 : 0,
				);
			});
		});

		describe("recording each run's cgroup peak (#6022)", () => {
			const measured = (
				f: ReturnType<typeof buildFixture>,
				tree: string,
				extra: object = {},
				argv: string[] = typecheck,
			) => {
				machine(f.dir, ["bash -l"], 9000);
				const tscPeakLog = path.join(f.dir, "tsc-peaks.jsonl");
				const done = main(
					argv,
					own(f, {
						tscScope: true,
						tscPeakLog,
						worktree: { toplevel: tree, cwd: tree },
						...extra,
					}),
				);
				const rows = () => readTscPeaks(tscPeakLog)?.rows ?? [];
				return { done, rows };
			};

			it("runs the command in a user scope and logs the peak it hands back, cold with no build info", async () => {
				const f = buildFixture();
				const tree = fs.mkdtempSync(path.join(f.dir, "tree-"));
				const { done, rows } = measured(f, tree);
				await tick();
				const [run] = f.spawned;
				expect(run?.args.slice(0, 7)).toEqual([
					"--user",
					"--scope",
					"--quiet",
					"--collect",
					"-p",
					"MemoryAccounting=yes",
					"--",
				]);
				expect(run?.args.slice(-3)).toEqual(["sh", "-c", "tsc --noEmit"]);
				run?.child.emit("spawn");
				run?.child.stdio[3]?.emit("data", "1938911232\n");
				run?.child.emit("exit", 2, null);
				expect(await done).toBe(2);
				expect(rows()).toEqual([
					expect.objectContaining({
						session: "s1",
						peakMb: 1849,
						cold: true,
						chargeMb: TSC_PEAK_MB,
						code: 2,
						command: "sh -c tsc --noEmit",
					}),
				]);
			});

			it("runs a warm launch under its charge as a hard cap, and logs it warm and capped (#6090)", async () => {
				const f = buildFixture();
				const tree = fs.mkdtempSync(path.join(f.dir, "tree-"));
				const { done, rows } = measured(f, tree, { tscLaunch: WARM_TSC });
				await tick();
				const [run] = f.spawned;
				expect(run?.args.slice(4, 13)).toEqual([
					"-p",
					"MemoryAccounting=yes",
					"-p",
					`MemoryMax=${TSC7_WARM_MB}M`,
					"-p",
					"MemorySwapMax=0",
					"-p",
					"OOMPolicy=continue",
					"--",
				]);
				expect(f.readMarkers()).toHaveLength(1);
				run?.child.emit("spawn");
				run?.child.stdio[3]?.emit("data", "1048576\noom_kill 0\n");
				run?.child.emit("exit", 0, null);
				expect(await done).toBe(0);
				expect(f.spawned).toHaveLength(1);
				expect(rows()).toEqual([
					expect.objectContaining({
						peakMb: 1,
						cold: false,
						chargeMb: TSC7_WARM_MB,
						capMb: TSC7_WARM_MB,
						capKilled: false,
					}),
				]);
			});

			it("runs a launch its cap killed once more, cold and uncapped, each run its own row (#6090)", async () => {
				const f = buildFixture();
				const tree = fs.mkdtempSync(path.join(f.dir, "tree-"));
				const { done, rows } = measured(f, tree, { tscLaunch: WARM_TSC });
				await tick();
				const [warm] = f.spawned;
				warm?.child.emit("spawn");
				warm?.child.stdio[3]?.emit("data", "1677721600\noom_kill 1\n");
				warm?.child.emit("exit", 137, null);
				for (let k = 0; k < 4; k += 1) await tick();
				expect(f.err.join("")).toMatch(
					new RegExp(
						`passed its ${TSC7_WARM_MB} MB cap .* queued again cold, charged ${TSC7_PEAK_MB} MB with no cap`,
					),
				);
				const [, cold] = f.spawned;
				expect(cold?.args.join(" ")).not.toMatch(/MemoryMax/);
				cold?.child.emit("spawn");
				cold?.child.stdio[3]?.emit("data", "1048576\noom_kill 0\n");
				cold?.child.emit("exit", 0, null);
				expect(await done).toBe(0);
				expect(f.spawned).toHaveLength(2);
				expect(rows()).toEqual([
					expect.objectContaining({
						cold: false,
						chargeMb: TSC7_WARM_MB,
						capMb: TSC7_WARM_MB,
						capKilled: true,
						code: 137,
					}),
					expect.objectContaining({
						cold: true,
						chargeMb: TSC7_PEAK_MB,
						capMb: null,
						capKilled: false,
						code: 0,
					}),
				]);
			});

			it("hands a request that joined a run its cap killed no result, only the cold run's (#6090)", async () => {
				const f = buildFixture();
				const tree = fs.mkdtempSync(path.join(f.dir, "tree-"));
				const results: string[] = [];
				const queueFs = {
					...fs,
					renameSync: (from: string, to: string) => {
						if (to.endsWith(".result.json"))
							results.push(fs.readFileSync(from, "utf8"));
						return fs.renameSync(from, to);
					},
				};
				const { done } = measured(f, tree, { tscLaunch: WARM_TSC, queueFs });
				await tick();
				f.spawned[0]?.child.emit("spawn");
				f.spawned[0]?.child.stdio[3]?.emit("data", "1677721600\noom_kill 1\n");
				f.spawned[0]?.child.emit("exit", 137, null);
				for (let k = 0; k < 4; k += 1) await tick();
				expect(results).toEqual([]);
				f.spawned[1]?.child.emit("spawn");
				f.spawned[1]?.child.stdio[3]?.emit("data", "1048576\n");
				f.spawned[1]?.child.emit("exit", 0, null);
				expect(await done).toBe(0);
				expect(results.map((r) => JSON.parse(r).code)).toEqual([0]);
			});

			it("reads a cap kill from the scope's oom_kill count, not from exit 137", async () => {
				const f = buildFixture();
				const tree = fs.mkdtempSync(path.join(f.dir, "tree-"));
				const { done, rows } = measured(f, tree, { tscLaunch: WARM_TSC });
				await tick();
				f.spawned[0]?.child.emit("spawn");
				f.spawned[0]?.child.stdio[3]?.emit("data", "1048576\noom_kill 0\n");
				f.spawned[0]?.child.emit("exit", 137, null);
				expect(await done).toBe(137);
				expect(f.spawned).toHaveLength(1);
				expect(rows()).toEqual([
					expect.objectContaining({ capKilled: false, code: 137 }),
				]);
			});

			it("logs no peak, and says so, for a scratch project under .claude/tmp/, where the plain `tsc --noEmit` cases above log one (#6091)", async () => {
				const f = buildFixture();
				const { done, rows } = measured(f, f.dir, {}, [
					"--tsc",
					"--",
					"tsc",
					"-p",
					".claude/tmp/tsconfig-probe-1.json",
				]);
				await tick();
				f.spawned[0]?.child.emit("spawn");
				f.spawned[0]?.child.stdio[3]?.emit("data", "98566144\n");
				f.spawned[0]?.child.emit("exit", 1, null);
				expect(await done).toBe(1);
				expect(rows()).toEqual([]);
				expect(f.err.join("")).toMatch(
					/scratch project or script .* 94 MB peak is not logged/,
				);
			});

			it("records nothing, and says so, where the scope hands back no peak", async () => {
				const f = buildFixture();
				const { done, rows } = measured(f, f.dir);
				await tick();
				f.spawned[0]?.child.emit("spawn");
				f.spawned[0]?.child.emit("exit", 0, null);
				expect(await done).toBe(0);
				expect(rows()).toEqual([]);
				expect(f.err.join("")).toMatch(/peak would not read/);
			});

			it("says nothing of a peak where the scope never started", async () => {
				const f = buildFixture();
				const { done, rows } = measured(f, f.dir);
				await tick();
				f.spawned[0]?.child.emit("error", new Error("ENOENT"));
				expect(await done).toBe(127);
				expect(rows()).toEqual([]);
				expect(f.err.join("")).toMatch(/would not start/);
				expect(f.err.join("")).not.toMatch(/peak would not read/);
			});

			it("runs the command bare where no user manager answers", async () => {
				const f = buildFixture();
				machine(f.dir, ["bash -l"], 9000);
				const done = main(typecheck, own(f));
				await tick();
				expect(f.spawned[0]).toMatchObject({
					command: "sh",
					args: ["-c", "tsc --noEmit"],
				});
				f.spawned[0]?.child.emit("exit", 0, null);
				expect(await done).toBe(0);
			});
		});

		describe("joining a queued run with the same worktree, directory and command (#5640)", () => {
			const Where = { toplevel: "/w/tree", cwd: "/w/tree" };

			const hub = () => {
				const f = buildFixture();
				const clock = { now: 1000, mono: 0 };
				let pending: (() => void)[] = [];
				const settle = async () => {
					for (let k = 0; k < 6; k += 1) await tick();
				};
				const poll = async (rounds = 1) => {
					for (let i = 0; i < rounds; i += 1) {
						const due = pending;
						pending = [];
						for (const resolve of due) resolve();
						await settle();
					}
				};
				const request = (
					pid: number,
					{
						open = () => true,
						words = typecheck,
						...extra
					}: { open?: () => boolean; words?: string[] } & Record<
						string,
						unknown
					> = {},
				) => {
					const out: string[] = [];
					const err: string[] = [];
					const stdout: string[] = [];
					const exits: number[] = [];
					const signals = new EventEmitter();
					const code = main(words, {
						...f.options(),
						pid,
						alive: () => true,
						worktree: Where,
						gate: () => null,
						turn: open,
						clock: () => clock.now,
						monoClock: () => clock.mono,
						sleepFn: () => new Promise<void>((r) => pending.push(r)),
						out: { write: (s: string) => out.push(s) },
						err: { write: (s: string) => err.push(s) },
						stdout: { write: (s: string) => stdout.push(s) },
						signals,
						exit: (c: number) => exits.push(c),
						...extra,
					});
					return { code, out, err, stdout, exits, signals };
				};
				const leftovers = () =>
					fs
						.readdirSync(f.dir)
						.filter((name) => /^wfc-tsc-(join|run)-/.test(name));
				const runMarker = (pid: number, at: number, extra: object = {}) =>
					fs.writeFileSync(
						path.join(f.dir, `wfc-suite-queue-${pid}.json`),
						JSON.stringify({
							pid,
							at,
							start: 0,
							...Where,
							command: typecheck.slice(2),
							session: "s9",
							...extra,
						}),
					);
				return { f, clock, poll, request, leftovers, runMarker };
			};

			const finishRun = (
				child: FakeChild,
				code: number,
				out = "src/a.ts(1,1): error TS2322\n",
			) => {
				child.emit("spawn");
				child.stdout.emit("data", out);
				child.stderr.emit("data", "tsc: warned\n");
				child.emit("exit", code, null);
			};

			it.each([
				["green", 0],
				["red", 2],
			])(
				"makes one spawn for two requests, the joiner taking its output and its %s exit",
				async (_colour, exit) => {
					const h = hub();
					let open = false;
					const a = h.request(101, { open: () => open });
					await tick();
					h.clock.now = 2000;
					const b = h.request(102);
					await h.poll();
					expect(h.f.spawned).toEqual([]);
					open = true;
					h.clock.now = 5000;
					await h.poll();
					expect(h.f.spawned).toHaveLength(1);
					finishRun(h.f.spawned[0].child, exit);
					expect(await a.code).toBe(exit);
					await h.poll();
					expect(await b.code).toBe(exit);
					expect(h.f.spawned).toHaveLength(1);
					expect(a.stdout.join("")).toBe("src/a.ts(1,1): error TS2322\n");
					expect(a.err.join("")).toBe("tsc: warned\n");
					expect(b.err).toEqual([
						"queue-run: joined the type-check pid 101 (session s1) queued at 1970-01-01T00:00:01.000Z; its output and exit code follow\n",
						"tsc: warned\n",
					]);
					expect(b.stdout.join("")).toBe("src/a.ts(1,1): error TS2322\n");
					expect(h.f.readLog()).toEqual([
						expect.objectContaining({ reason: "opened", kind: "tsc" }),
						expect.objectContaining({
							reason: "opened",
							kind: "tsc",
							session: "s1",
							at: new Date(5000).toISOString(),
							waitS: 3,
							chargeMb: TSC_PEAK_MB,
							joined: { pid: 101, session: "s1" },
						}),
					]);
					expect(h.f.readLog()[0]).not.toHaveProperty("joined");
					expect(h.leftovers()).toEqual([]);
				},
			);

			it("joins across sessions, the joiner holding no place in the queue", async () => {
				const h = hub();
				h.request(111, { open: () => false, sessionId: "parent" });
				await tick();
				h.clock.now = 2000;
				const b = h.request(112, { sessionId: "other" });
				await h.poll();
				expect(h.f.spawned).toEqual([]);
				expect(h.f.readMarkers()).toEqual(["wfc-suite-queue-111.json"]);
				expect(b.err).toEqual([]);
			});

			it("queues a run of its own behind a run that has spawned, which a later request joins", async () => {
				const h = hub();
				const a = h.request(121);
				await tick();
				h.f.spawned[0].child.emit("spawn");
				let open = false;
				h.clock.now = 2000;
				const b = h.request(122, { open: () => open });
				await h.poll();
				expect(h.f.spawned).toHaveLength(1);
				h.clock.now = 3000;
				const c = h.request(123);
				await h.poll();
				expect(h.f.spawned).toHaveLength(1);
				h.f.spawned[0].child.emit("exit", 0, null);
				expect(await a.code).toBe(0);
				open = true;
				await h.poll();
				expect(h.f.spawned).toHaveLength(2);
				finishRun(h.f.spawned[1].child, 2);
				expect(await b.code).toBe(2);
				await h.poll();
				expect(await c.code).toBe(2);
				expect(c.err[0]).toMatch(/joined the type-check pid 122 /);
			});

			it.each([
				["another worktree", { worktree: { toplevel: "/w/b", cwd: "/w/b" } }],
				[
					"another working directory",
					{ worktree: { toplevel: "/w/tree", cwd: "/w/tree/sub" } },
				],
				[
					"another command",
					{
						words: ["--tsc", "--", "npx", "tsc", "-p", "tsconfig.strict.json"],
					},
				],
			])("never joins a run from %s", async (_why, extra) => {
				const h = hub();
				h.request(131, { open: () => false });
				await tick();
				h.clock.now = 2000;
				const b = h.request(132, extra);
				await h.poll();
				expect(h.f.spawned).toHaveLength(1);
				expect(b.err).toEqual([]);
			});

			it("settles a near tie on the earlier marker, by `at` then pid", async () => {
				const later = hub();
				later.runMarker(141, 1000);
				later.request(142);
				await later.poll();
				expect(later.f.spawned).toEqual([]);

				const earlier = hub();
				earlier.runMarker(152, 1000);
				earlier.request(151);
				await earlier.poll();
				expect(earlier.f.spawned).toHaveLength(1);
			});

			it("joins a run the per-session cap holds, by its ask, not its entry (#5595)", async () => {
				const h = hub();
				h.runMarker(261, 1000, { enteredAt: 9000 });
				h.clock.now = 2000;
				h.request(262);
				await h.poll();
				expect(h.f.spawned).toEqual([]);
				expect(h.f.readMarkers()).toEqual(["wfc-suite-queue-261.json"]);
			});

			it("never joins a run admitted and not yet stamped spawned", async () => {
				const h = hub();
				h.runMarker(241, 500, { admitted: true });
				const b = h.request(242, { open: () => false });
				await h.poll();
				expect(h.f.readMarkers()).toEqual([
					"wfc-suite-queue-241.json",
					"wfc-suite-queue-242.json",
				]);
				expect(h.leftovers()).toEqual([]);
				expect(b.err).toEqual([]);
			});

			it("polls again, never falling back, on a marker read mid-write", async () => {
				const h = hub();
				let open = false;
				h.request(251, { open: () => open });
				await tick();
				h.clock.now = 2000;
				const b = h.request(252);
				await h.poll();
				const marker = path.join(h.f.dir, "wfc-suite-queue-251.json");
				const whole = fs.readFileSync(marker, "utf8");
				fs.writeFileSync(marker, whole.slice(0, 10));
				await h.poll(2);
				expect(h.f.spawned).toEqual([]);
				fs.writeFileSync(marker, whole);
				open = true;
				await h.poll();
				finishRun(h.f.spawned[0].child, 0);
				await h.poll();
				expect(await b.code).toBe(0);
				expect(h.f.spawned).toHaveLength(1);
			});

			it("runs a nested type-check at once, joining nothing", async () => {
				const h = hub();
				h.request(171, { open: () => false });
				await tick();
				const outer = path.join(h.f.dir, "wfc-suite-queue-20.json");
				fs.writeFileSync(
					outer,
					JSON.stringify({ pid: 20, at: 0, admitted: true, spawned: true }),
				);
				h.clock.now = 2000;
				h.request(172, {
					env: { WFC_TSC_SLOT: outer },
					parentOf: () => 20,
				});
				await tick();
				expect(h.f.spawned).toHaveLength(1);
			});

			it("refuses at the wait bound, counted from its ask, a joiner whose run has not spawned", async () => {
				const h = hub();
				h.request(181, { open: () => false });
				await tick();
				h.clock.mono = 1000;
				const b = h.request(182, { timeoutMs: 10_000 });
				await h.poll();
				h.clock.mono = 11_000;
				await h.poll();
				expect(await b.code).toBe(SUITE_NOT_RUN_EXIT);
				expect(b.out.join("")).toMatch(
					/the type-check pid 181 this request joined had not started after 10s/,
				);
				expect(h.f.readLog()).toEqual([
					expect.objectContaining({
						reason: "timeout",
						kind: "tsc",
						waitS: 10,
						joined: { pid: 181, session: "s1" },
					}),
				]);
				expect(h.leftovers()).toEqual([]);
				expect(h.f.spawned).toEqual([]);
			});

			it("falls back to its own run at its original place and wait clock when the run is refused", async () => {
				const h = hub();
				h.request(191, { open: () => false, timeoutMs: 5000 });
				await tick();
				h.clock.now = 2000;
				h.clock.mono = 1000;
				const b = h.request(192, { open: () => false, timeoutMs: 10_000 });
				await h.poll();
				h.clock.now = 9000;
				h.clock.mono = 6000;
				await h.poll(2);
				expect(
					JSON.parse(
						fs.readFileSync(
							path.join(h.f.dir, "wfc-suite-queue-192.json"),
							"utf8",
						),
					).at,
				).toBe(2000);
				h.clock.mono = 11_000;
				await h.poll();
				expect(await b.code).toBe(SUITE_NOT_RUN_EXIT);
				const rows = h.f.readLog();
				expect(rows).toEqual([
					expect.objectContaining({ reason: "refused" }),
					expect.objectContaining({ reason: "refused", waitS: 10 }),
				]);
				expect(rows[1]).not.toHaveProperty("joined");
				expect(h.f.spawned).toEqual([]);
			});

			it.each([
				[
					"its child never starts",
					(h: ReturnType<typeof hub>) =>
						h.f.spawned[0].child.emit("error", new Error("ENOENT")),
				],
				[
					"its runner dies",
					(_h: ReturnType<typeof hub>, dead: Set<number>) => dead.add(201),
				],
				[
					"its child is killed by a signal after it spawned",
					(h: ReturnType<typeof hub>) => {
						h.f.spawned[0].child.emit("spawn");
						h.f.spawned[0].child.stdout.emit("data", "partial\n");
						h.f.spawned[0].child.emit("exit", null, "SIGTERM");
					},
				],
			])("queues its own run when %s", async (_why, leave) => {
				const h = hub();
				const dead = new Set<number>();
				const alive = (pid: number) => !dead.has(pid);
				let open = false;
				h.request(201, { open: () => open, alive });
				await tick();
				h.clock.now = 2000;
				h.request(202, { alive });
				await h.poll();
				open = true;
				await h.poll();
				expect(h.f.spawned).toHaveLength(1);
				leave(h, dead);
				await h.poll(2);
				expect(h.f.spawned).toHaveLength(2);
			});

			it.each([
				["before", 1500],
				["after", 3000],
			])(
				"joins another queued same-key run, queued %s its own ask, when its run leaves without a result",
				async (_when, queuedAt) => {
					const h = hub();
					h.request(211, { open: () => false, timeoutMs: 5000 });
					await tick();
					h.clock.now = 2000;
					const b = h.request(212);
					await h.poll();
					h.runMarker(215, queuedAt);
					h.clock.mono = 6000;
					await h.poll(2);
					expect(h.f.spawned).toEqual([]);
					const stem = path.join(h.f.dir, "wfc-tsc-run-215-0");
					fs.writeFileSync(`${stem}.out`, "clean\n");
					fs.writeFileSync(`${stem}.err`, "");
					fs.writeFileSync(
						`${stem}.result.json`,
						JSON.stringify({
							code: 0,
							signal: null,
							spawnedAt: 4000,
							endedAt: 7000,
						}),
					);
					fs.rmSync(path.join(h.f.dir, "wfc-suite-queue-215.json"));
					await h.poll();
					expect(await b.code).toBe(0);
					expect(b.stdout.join("")).toBe("clean\n");
					expect(h.f.readLog().at(-1)).toMatchObject({
						reason: "opened",
						waitS: 2,
						joined: { pid: 215, session: "s9" },
					});
					expect(h.leftovers()).toEqual([]);
				},
			);

			it("drops its join marker and logs `killed` when a signal ends its wait", async () => {
				const h = hub();
				h.request(221, { open: () => false });
				await tick();
				const b = h.request(222);
				await h.poll();
				b.signals.emit("SIGINT");
				expect(b.exits).toEqual([130]);
				expect(h.f.readLog()).toEqual([
					expect.objectContaining({
						reason: "killed",
						signal: "SIGINT",
						joined: { pid: 221, session: "s1" },
					}),
				]);
				expect(h.leftovers()).toEqual([]);
			});

			it("closes every capture file it opened when its child ends on a signal", async () => {
				const h = hub();
				const open = new Set<number>();
				const queueFs = {
					...fs,
					openSync: (file: string, flags: string) => {
						const fd = fs.openSync(file, flags);
						if (path.basename(file).startsWith("wfc-tsc-run-")) open.add(fd);
						return fd;
					},
					closeSync: (fd: number) => {
						open.delete(fd);
						return fs.closeSync(fd);
					},
				};
				const a = h.request(271, { queueFs });
				await tick();
				expect(open.size).toBe(2);
				h.f.spawned[0].child.emit("spawn");
				h.f.spawned[0].child.emit("exit", null, "SIGTERM");
				expect(await a.code).toBe(143);
				expect(open.size).toBe(0);
				expect(h.leftovers()).toEqual([]);
			});

			it("stamps a joiner killed after its run spawned at the injected wall clock", async () => {
				const h = hub();
				let open = false;
				h.request(241, { open: () => open });
				await tick();
				h.clock.now = 2000;
				const b = h.request(242);
				await h.poll();
				open = true;
				await h.poll();
				h.f.spawned[0].child.emit("spawn");
				h.clock.now = 6000;
				await h.poll();
				h.clock.now = 9000;
				b.signals.emit("SIGINT");
				expect(h.f.readLog().at(-1)).toMatchObject({
					reason: "killed",
					at: new Date(6000).toISOString(),
					joined: { pid: 241, session: "s1" },
				});
			});

			it("says so and still runs when its capture files will not open", async () => {
				const h = hub();
				const queueFs = {
					...fs,
					openSync: (file: string, flags: string) => {
						if (path.basename(file).startsWith("wfc-tsc-run-"))
							throw new Error("EACCES");
						return fs.openSync(file, flags);
					},
				};
				const a = h.request(251, { queueFs });
				await tick();
				finishRun(h.f.spawned[0].child, 0);
				expect(await a.code).toBe(0);
				expect(a.stdout.join("")).toBe("src/a.ts(1,1): error TS2322\n");
				expect(a.out.join("")).toMatch(
					/could not open this type-check's capture files .*\(EACCES\) — it runs, but a request that joined it joins another queued run or runs its own/,
				);
			});

			it("says so and queues its own run when its join marker will not write", async () => {
				const h = hub();
				h.request(261, { open: () => false });
				await tick();
				const queueFs = {
					...fs,
					writeFileSync: (file: string, data: string) => {
						if (path.basename(file).includes("wfc-tsc-join-"))
							throw new Error("ENOSPC");
						return fs.writeFileSync(file, data);
					},
				};
				h.clock.now = 2000;
				const b = h.request(262, { open: () => false, queueFs });
				await h.poll();
				expect(b.out.join("")).toMatch(
					/could not write a join marker .*\(ENOSPC\) — queueing a type-check of its own instead/,
				);
				expect(h.f.readMarkers().sort()).toEqual([
					"wfc-suite-queue-261.json",
					"wfc-suite-queue-262.json",
				]);
			});

			it("says so, and still takes the verdict, when its join marker will not remove", async () => {
				const h = hub();
				let open = false;
				const a = h.request(281, { open: () => open });
				await tick();
				const queueFs = {
					...fs,
					rmSync: (file: string, opts: object) => {
						if (path.basename(file).startsWith("wfc-tsc-join-"))
							throw new Error("EBUSY");
						return fs.rmSync(file, opts);
					},
				};
				h.clock.now = 2000;
				const b = h.request(282, { queueFs });
				await h.poll();
				open = true;
				await h.poll();
				finishRun(h.f.spawned[0].child, 0);
				expect(await a.code).toBe(0);
				await h.poll();
				expect(await b.code).toBe(0);
				expect(b.out.join("")).toMatch(
					/could not remove its join marker .*\(EBUSY\) — the stale sweep removes it once this process exits/,
				);
			});

			it("on fallback joins a later same-key run even past another key's waiter, as the spec's Fallback decision rules", async () => {
				const h = hub();
				h.request(291, { open: () => false, timeoutMs: 5000 });
				await tick();
				h.clock.now = 2000;
				h.request(292, { open: () => false });
				await h.poll();
				fs.writeFileSync(
					path.join(h.f.dir, "wfc-suite-queue-293.json"),
					JSON.stringify({
						pid: 293,
						at: 2500,
						start: 0,
						toplevel: "/other",
						cwd: "/other",
						command: typecheck.slice(2),
						session: "s8",
					}),
				);
				h.runMarker(295, 3000);
				h.clock.mono = 6000;
				await h.poll(2);
				expect(h.f.readMarkers()).not.toContain("wfc-suite-queue-292.json");
				expect(h.leftovers()).toContain("wfc-tsc-join-292.json");
				expect(h.f.spawned).toEqual([]);
			});

			it("leaves no capture behind a run nobody joined", async () => {
				const h = hub();
				const a = h.request(231);
				await tick();
				finishRun(h.f.spawned[0].child, 0);
				expect(await a.code).toBe(0);
				expect(a.stdout.join("")).toBe("src/a.ts(1,1): error TS2322\n");
				expect(h.leftovers()).toEqual([]);
			});
		});

		it.each([["npm run test"], ["pytest"]])(
			"refuses %s, a suite, before it queues",
			async (command) => {
				const f = buildFixture();
				expect(
					await main(["--tsc", "--", ...command.split(" ")], f.options()),
				).toBe(2);
				expect(f.err.join("")).toMatch(/--tsc holds the type-check slot/);
				expect(f.spawned).toEqual([]);
			},
		);

		it("refuses --seat beside it", async () => {
			const f = buildFixture();
			expect(
				await main(["--seat", "--tsc", "--", "node", "x.js"], f.options()),
			).toBe(2);
			expect(f.err.join("")).toMatch(/hold different slots/);
		});
	});
});
