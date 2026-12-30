// @vitest-environment node

import { spawn as realSpawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { DirectGate } from "./lib/direct-run.mts";
import {
	directGateFor,
	joinTimeout,
	openBeforeHold,
	openDirect,
} from "./lib/direct-run.mts";
import { exitCodeOf } from "./lib/process-fixture.ts";
import {
	dirs,
	fakeFs,
	firstCall,
	isolateEach,
	parkedChild,
	qdir,
	REAL_CHILD_TIMEOUT_MS,
	readJsonl,
	repo,
	SHARED_FLAG,
	spawnReturning,
	WHOLE,
	wholeRepo,
} from "./lib/run-vitest-testkit.ts";
import { LANDER_RUN } from "./lib/session-id.js";
import { SUITE_NOT_RUN_EXIT } from "./lib/suite-output.js";
import { directMark, queueSeat, readPeerClimbMb } from "./lib/suite-queue.js";
import { waitUntil } from "./lib/wait-for.ts";
import { main } from "./run-vitest.js";

isolateEach();

describe("`--queue`, which waits for the suite-count cap (mantahostels#2024)", () => {
	const quiet = { write: () => true };

	const runCoded = async (argv: string[], extra: Record<string, unknown>) => {
		const { spawnFn, calls } = spawnReturning({ code: 0 });
		const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
		try {
			const code = await main(argv, {
				spawnFn,
				root: repo(),
				fs: fakeFs(),
				out: quiet,
				queueDir: qdir(),
				...extra,
			});
			return { calls, code };
		} finally {
			stdout.mockRestore();
		}
	};
	const run = async (argv: string[], extra: Record<string, unknown>) =>
		(await runCoded(argv, extra)).calls;

	it("consumes the flag rather than handing it to vitest", async () => {
		const calls = await run(["--queue", "-t", "corpus"], {
			gate: () => false,
		});
		const { args } = firstCall(calls);
		expect(args).toEqual(["run", "-t", "corpus"]);
	});

	it("does not wait at all when the gate is already open", async () => {
		const sleepFn = vi.fn(() => Promise.resolve());
		await run(["--queue", ...WHOLE], { gate: () => false, sleepFn });
		expect(sleepFn).not.toHaveBeenCalled();
	});

	it("polls until the gate opens, then runs", async () => {
		let closed = 3;
		const sleepFn = vi.fn(() => Promise.resolve());
		const calls = await run(["--queue", ...WHOLE], {
			gate: () => closed-- > 0,
			sleepFn,
		});
		expect(sleepFn).toHaveBeenCalledTimes(3);
		expect(calls).toHaveLength(1);
	});

	it("refuses a whole suite, spawning nothing, once the timeout is reached on the count cap", async () => {
		const queueLog = path.join(qdir(), "exits.jsonl");
		const said: string[] = [];
		const calls = await run(["--queue", ...WHOLE], {
			root: wholeRepo(),
			gate: () => ({ limb: "count" }),
			sleepFn: () => Promise.resolve(),
			timeoutMs: -1,
			out: { write: (s: string) => said.push(s) },
			queueLog,
		});
		expect(calls).toHaveLength(0);
		expect(readJsonl(queueLog)).toMatchObject([
			{ reason: "refused", limb: "count" },
		]);
		expect(said.join("")).toMatch(/wait bound — refused, not run/);
	});

	it("puts on its exit line the older part-suites its turn passed (#3115)", async () => {
		const queueDir = qdir();
		const queueLog = path.join(queueDir, "exits.jsonl");
		fs.writeFileSync(
			path.join(queueDir, "wfc-suite-queue-1.json"),
			JSON.stringify({
				pid: 1,
				at: Date.now() - 1000,
				part: true,
				memoryHeld: true,
			}),
		);
		const calls = await run(["--queue", SHARED_FLAG, "scripts/a.test.ts"], {
			gate: () => false,
			alive: () => true,
			queueDir,
			queueLog,
		});
		expect(calls).toHaveLength(1);
		expect(readJsonl(queueLog)).toMatchObject([
			{ reason: "opened", passed: 1 },
		]);
	});

	it("runs a part-suite anyway once the timeout is reached on the count cap", async () => {
		const calls = await run(["--queue", SHARED_FLAG, "scripts/a.test.ts"], {
			gate: () => ({ limb: "count" }),
			sleepFn: () => Promise.resolve(),
			timeoutMs: -1,
		});
		expect(calls).toHaveLength(1);
	});

	it("refuses, spawning nothing and leaving the queue, once the timeout is reached on the memory rung", async () => {
		const queueDir = qdir();
		const queueLog = path.join(queueDir, "exits.jsonl");
		const said: string[] = [];
		const { spawnFn, calls } = spawnReturning({ code: 0 });
		const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
		let code: number;
		try {
			code = await main(["--queue", ...WHOLE], {
				spawnFn,
				root: repo(),
				fs: fakeFs(),
				out: { write: (s: string) => said.push(s) },
				queueDir,
				queueLog,
				gate: () => ({ limb: "memory", mb: 900, rungMb: 3250 }),
				sleepFn: () => Promise.resolve(),
				timeoutMs: -1,
			});
		} finally {
			stdout.mockRestore();
		}
		expect(calls).toHaveLength(0);
		expect(code).toBe(SUITE_NOT_RUN_EXIT);
		expect(
			fs.readdirSync(queueDir).filter((f) => f.startsWith("wfc-suite-queue-")),
		).toEqual([]);
		expect(readJsonl(queueLog)).toMatchObject([
			{ reason: "refused", limb: "memory" },
		]);
		expect(said.join("")).toMatch(/gate still denies on memory/);
	});

	it("re-reads the load after the gate opens, and spawns nothing on a refusal (#834)", async () => {
		const order: string[] = [];
		let closed = 1;
		const { calls, code } = await runCoded(["--queue", ...WHOLE], {
			gate: () => {
				order.push("gate");
				return closed-- > 0;
			},
			sleepFn: () => Promise.resolve(),
			loadHold: () => {
				order.push("load");
				return Promise.resolve(false);
			},
		});
		expect(order).toEqual(["gate", "gate", "load"]);
		expect(calls).toHaveLength(0);
		expect(code).toBe(SUITE_NOT_RUN_EXIT);
	});

	it("reads the gate again after the load hold, before it runs (#2622)", async () => {
		const order: string[] = [];
		const calls = await run(["--queue", ...WHOLE], {
			gate: () => {
				order.push("gate");
				return false;
			},
			loadHold: () => {
				order.push("load");
				return Promise.resolve(true);
			},
		});
		expect(order).toEqual(["gate", "load", "gate"]);
		expect(calls).toHaveLength(1);
	});

	it("runs once the re-read admits", async () => {
		const calls = await run(["--queue", ...WHOLE], {
			gate: () => false,
			loadHold: () => Promise.resolve(true),
		});
		expect(calls).toHaveLength(1);
	});

	describe("inside a `queue-run.js --seat` seat (#2918)", () => {
		const seated = (extra: Record<string, unknown>) => {
			const queueDir = qdir();
			const held = queueSeat({
				queue: { queueDir, pid: 20 },
				join: { weight: { resolvedFiles: 1, wholeSlot: false } },
			});
			held.spawned();
			const seat = held.ticket;
			return {
				queueDir,
				queueLog: path.join(queueDir, "exits.jsonl"),
				env: { WFC_SUITE_SEAT: seat },
				alive: () => true,
				parentOf: (pid: number) => (pid === process.pid ? 20 : 1),
				...extra,
			};
		};
		const readQueueMarkers = (dir: string) =>
			fs.readdirSync(dir).filter((f) => f.startsWith("wfc-suite-queue-"));

		it("runs a part-suite past the count cap, its marker gone and no exit line written", async () => {
			const o = seated({ gate: () => ({ limb: "count" }) });
			const calls = await run(["--queue", SHARED_FLAG, "scripts/a.test.ts"], o);
			expect(calls).toHaveLength(1);
			expect(readQueueMarkers(o.queueDir)).toEqual(["wfc-suite-queue-20.json"]);
			expect(fs.existsSync(o.queueLog)).toBe(false);
		});

		it("stamps its marker admitted before it spawns", async () => {
			const o = seated({ gate: () => false });
			let stamped: unknown;
			const { spawnFn, calls } = spawnReturning({ code: 0 });
			const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
			try {
				await main(["--queue", SHARED_FLAG, "scripts/a.test.ts"], {
					spawnFn: (...args: Parameters<typeof spawnFn>) => {
						stamped = JSON.parse(
							fs.readFileSync(
								path.join(o.queueDir, `wfc-suite-queue-${process.pid}.json`),
								"utf8",
							),
						);
						return spawnFn(...args);
					},
					root: repo(),
					fs: fakeFs(),
					out: quiet,
					...o,
				});
			} finally {
				stdout.mockRestore();
			}
			expect(calls).toHaveLength(1);
			expect(stamped).toMatchObject({ admitted: true, part: true });
		});

		it("logs a wait the memory rung held, as kind `seat` (#2911)", async () => {
			let held = 2;
			let now = 0;
			const o = seated({
				gate: () =>
					held-- > 0 ? { limb: "memory", mb: 900, rungMb: 3250 } : false,
				sleepFn: () => {
					now += 10_000;
					return Promise.resolve();
				},
				monoClock: () => now,
			});
			const calls = await run(["--queue", SHARED_FLAG, "scripts/a.test.ts"], o);
			expect(calls).toHaveLength(1);
			expect(readJsonl(o.queueLog)).toMatchObject([
				{ reason: "opened", kind: "seat", waitS: 20 },
			]);
		});

		it("stamps its marker memoryHeld while the rung holds it (#3058)", async () => {
			let held = 1;
			const readOwnMarker = () =>
				JSON.parse(
					fs.readFileSync(
						path.join(o.queueDir, `wfc-suite-queue-${process.pid}.json`),
						"utf8",
					),
				);
			const stamps: unknown[] = [];
			const o = seated({
				gate: () =>
					held-- > 0 ? { limb: "memory", mb: 900, rungMb: 3250 } : false,
				sleepFn: () => {
					stamps.push(readOwnMarker().memoryHeld);
					return Promise.resolve();
				},
			});
			const calls = await run(["--queue", SHARED_FLAG, "scripts/a.test.ts"], o);
			expect(calls).toHaveLength(1);
			expect(stamps).toEqual([true]);
		});

		it("still waits on the memory rung, and refuses at the bound", async () => {
			const said: string[] = [];
			const o = seated({
				gate: () => ({ limb: "memory", mb: 900, rungMb: 3250 }),
				sleepFn: () => Promise.resolve(),
				timeoutMs: -1,
				out: { write: (s: string) => said.push(s) },
			});
			const { calls, code } = await runCoded(
				["--queue", SHARED_FLAG, "scripts/a.test.ts"],
				o,
			);
			expect(calls).toHaveLength(0);
			expect(code).toBe(SUITE_NOT_RUN_EXIT);
			expect(said.join("")).toMatch(/gate still denies on memory/);
			expect(readQueueMarkers(o.queueDir)).toEqual(["wfc-suite-queue-20.json"]);
			expect(readJsonl(o.queueLog)).toMatchObject([
				{ reason: "refused", kind: "seat", limb: "memory" },
			]);
		});

		const beside = (at: number) => {
			const queueDir = path.join(qdir(), "wfc-suite-queue");
			fs.mkdirSync(queueDir);
			const o = seated({ queueDir, gate: () => false });
			const tsc = queueSeat({
				queue: {
					queueDir: path.join(path.dirname(queueDir), "wfc-tsc-queue"),
					pid: 22,
					clock: () => at,
					alive: () => true,
				},
			});
			tsc.stamps.onClimbStamp(true);
			const readSeat = () =>
				JSON.parse(fs.readFileSync(o.env.WFC_SUITE_SEAT, "utf8"));
			return { o, tsc, readSeat };
		};

		it("waits while an older `tsc` the climb holds is stamped, yielding its charge, and runs once it spawns (#4766)", async () => {
			const { o, tsc, readSeat } = beside(0);
			const yielding: unknown[] = [];
			try {
				const calls = await run(["--queue", SHARED_FLAG, "scripts/a.test.ts"], {
					...o,
					sleepFn: () => {
						yielding.push(readSeat().yielding);
						tsc.spawned();
						return Promise.resolve();
					},
				});
				expect(yielding).toEqual([true]);
				expect(calls).toHaveLength(1);
				expect(readSeat().yielding).toBe(undefined);
				expect(readJsonl(o.queueLog)).toMatchObject([
					{ reason: "opened", kind: "seat" },
				]);
			} finally {
				tsc.leave();
			}
		});

		it("never waits on a `tsc` that joined after its run (#4766)", async () => {
			const { o, tsc } = beside(Date.now() + 60_000);
			let slept = false;
			try {
				const calls = await run(["--queue", SHARED_FLAG, "scripts/a.test.ts"], {
					...o,
					sleepFn: () => {
						slept = true;
						return Promise.resolve();
					},
				});
				expect(slept).toBe(false);
				expect(calls).toHaveLength(1);
			} finally {
				tsc.leave();
			}
		});

		it("queues a whole suite as any other, the seat being part", async () => {
			const o = seated({ root: wholeRepo(), gate: () => false });
			const calls = await run(["--queue", ...WHOLE], o);
			expect(calls).toHaveLength(1);
			expect(readJsonl(o.queueLog)).toMatchObject([{ reason: "opened" }]);
		});
	});

	describe("the exit log, one line per queue exit (#1215)", () => {
		const logIn = () => path.join(qdir(), "exits.jsonl");

		it("logs an open gate with its wait, kind and session", async () => {
			const queueLog = logIn();
			let closed = 2;
			await run(["--queue", ...WHOLE], {
				gate: () => closed-- > 0,
				sleepFn: () => Promise.resolve(),
				queueLog,
				sessionId: "sess-open",
			});
			const [line, ...more] = readJsonl(queueLog);
			expect(more).toEqual([]);
			expect(line).toMatchObject({
				reason: "opened",
				kind: "full",
				session: "sess-open",
				empty: false,
				pid: process.pid,
			});
			expect(line.waitS).toBe(0);
			expect(Number.isNaN(Date.parse(line.at))).toBe(false);
		});

		it("logs a part-suite's timeout that ran anyway, naming the count limb", async () => {
			const queueLog = logIn();
			await run(["--queue", SHARED_FLAG, "scripts/a.test.ts"], {
				gate: () => ({ limb: "count" }),
				sleepFn: () => Promise.resolve(),
				timeoutMs: -1,
				queueLog,
			});
			expect(readJsonl(queueLog)).toMatchObject([
				{ reason: "timeout", limb: "count", session: null, empty: false },
			]);
		});

		it("names the launch's kind", async () => {
			const queueLog = logIn();
			await run(["--queue", "-t", "corpus"], { gate: () => false, queueLog });
			expect(readJsonl(queueLog).map((l) => l.kind)).toEqual(["named"]);
		});

		it("never costs the run when the log cannot be written", async () => {
			const queueLog = path.join(qdir(), "missing", "exits.jsonl");
			const said: string[] = [];
			const calls = await run(["--queue", ...WHOLE], {
				gate: () => false,
				queueLog,
				err: { write: (line: string) => said.push(line) },
			});
			expect(calls).toHaveLength(1);
			expect(fs.existsSync(queueLog)).toBe(false);
			expect(said.join("")).toMatch(/this exit was not logged/);
		});
	});
});

describe("the queue's ordering, so waiters do not stampede (mantahostels#2024)", () => {
	it("holds its place until the run finishes", async () => {
		const queueDir = qdir();
		const { spawnFn: inner } = spawnReturning({ code: 0 });
		const atSpawn: number[] = [];
		const spawnFn = ((...args: unknown[]) => {
			atSpawn.push(fs.readdirSync(queueDir).length);
			return (inner as (...a: unknown[]) => unknown)(...args);
		}) as typeof inner;
		const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
		try {
			await main(["--queue", ...WHOLE], {
				spawnFn,
				root: repo(),
				fs: fakeFs(),
				out: { write: () => true },
				queueDir,
				pid: 11,
				clock: () => 100,
				gate: () => null,
			});
		} finally {
			stdout.mockRestore();
		}
		expect(atSpawn).toEqual([1]);
		expect(fs.readdirSync(queueDir)).toEqual([]);
	});
});

describe("a waiter that is KILLED, not resolved (mantahostels#2034)", {
	timeout: REAL_CHILD_TIMEOUT_MS,
}, () => {
	it("logs its exit when it is SIGTERMed mid-wait", async () => {
		const queueDir = fs.mkdtempSync(path.join(os.tmpdir(), "killq-"));
		dirs.push(queueDir);
		const queueLog = path.join(queueDir, "exits.jsonl");
		const waiter = `
			const { main } = require(${JSON.stringify(path.resolve("scripts/run-vitest.js"))});
			let told = false;
			main(["--queue", "--full=coverage"], {
				queueDir: ${JSON.stringify(queueDir)},
				queueLog: ${JSON.stringify(queueLog)},
				out: { write: () => true },
				gate: () => {
					if (!told) process.stdout.write("waiting\\n");
					told = true;
					return true;
				},
				sleepFn: () => new Promise((r) => setTimeout(r, 50)),
			});
		`;
		const child = await new Promise<import("node:child_process").ChildProcess>(
			(resolve) => {
				const c = realSpawn(process.execPath, ["-e", waiter], {
					stdio: ["ignore", "pipe", "inherit"],
					env: { ...process.env, CLAUDE_CODE_SESSION_ID: "sess-kill" },
				});
				c.stdout?.on("data", () => resolve(c));
			},
		);
		const exited = exitCodeOf(child);
		child.kill("SIGTERM");
		const code = await exited;

		expect(code).toBe(143);
		expect(
			fs.readdirSync(queueDir).filter((f) => f.startsWith("wfc-suite-queue-")),
		).toEqual([]);
		expect(readJsonl(queueLog)).toMatchObject([
			{
				reason: "killed",
				signal: "SIGTERM",
				kind: "full",
				session: "sess-kill",
				empty: false,
				pid: child.pid,
			},
		]);
	});
});

describe("an unqueued run's direct marker, from its start to its exit (#7323)", () => {
	it("holds its admitted peak while it runs, read before the marker is written, and drops it on exit", async () => {
		const queueDir = path.join(qdir(), "wfc-suite-queue");
		const directDir = path.join(path.dirname(queueDir), "wfc-suite-direct");
		const marker = path.join(directDir, `wfc-suite-queue-${process.pid}.json`);
		const markedAtAdmission: boolean[] = [];
		let held: unknown;
		const { spawnFn, calls } = spawnReturning({ code: 0 });
		const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
		try {
			await main([SHARED_FLAG, "scripts/a.test.ts"], {
				spawnFn: (...args: Parameters<typeof spawnFn>) => {
					held = JSON.parse(fs.readFileSync(marker, "utf8"));
					return spawnFn(...args);
				},
				readAdmission: () => {
					markedAtAdmission.push(fs.existsSync(marker));
					return {
						mode: "peak",
						kind: "named",
						sizedBy: "named",
						bucket: "1",
						p99Mb: 900,
						rungMb: 2200,
						climbMb: 0,
						samples: 30,
						perFileMb: 0,
					};
				},
				root: repo(),
				fs: fakeFs(),
				out: { write: () => true },
				queueDir,
			});
		} finally {
			stdout.mockRestore();
		}
		expect(calls).toHaveLength(1);
		expect(markedAtAdmission).toEqual([false]);
		expect(held).toMatchObject({
			pid: process.pid,
			spawned: true,
			part: true,
			files: 1,
			chargeMb: 900,
		});
		expect(fs.existsSync(marker)).toBe(false);
	});

	it("holds the marker its entry opened before the load hold, and drops that one on exit", async () => {
		const queueDir = path.join(qdir(), "wfc-suite-queue");
		const marker = path.join(
			path.dirname(queueDir),
			"wfc-suite-direct",
			`wfc-suite-queue-${process.pid}.json`,
		);
		const opened = directMark({
			weight: { resolvedFiles: 1, wholeSlot: false },
			queueDir,
		});
		let held = false;
		const { spawnFn } = spawnReturning({ code: 0 });
		const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
		try {
			await main([SHARED_FLAG, "scripts/a.test.ts"], {
				spawnFn: (...args: Parameters<typeof spawnFn>) => {
					held = fs.existsSync(marker);
					return spawnFn(...args);
				},
				direct: { mark: opened, admission: null },
				root: repo(),
				fs: fakeFs(),
				out: { write: () => true },
				queueDir,
			});
		} finally {
			stdout.mockRestore();
		}
		expect(held).toBe(true);
		expect(fs.existsSync(marker)).toBe(false);
	});

	it("opens the marker before the reap and load hold, keeps it through a refused hold, and leaves it on exit", async () => {
		const queueDir = path.join(qdir(), "wfc-suite-queue");
		const marker = path.join(
			path.dirname(queueDir),
			"wfc-suite-direct",
			`wfc-suite-queue-${process.pid}.json`,
		);
		const exits: (() => void)[] = [];
		const heldWith: boolean[] = [];
		const code = await openBeforeHold(
			["scripts/a.test.ts"],
			() => {
				heldWith.push(fs.existsSync(marker));
				return Promise.resolve(1);
			},
			{ queueDir, onExit: (leave) => exits.push(leave) },
		);
		expect(code).toBe(1);
		expect(heldWith).toEqual([true]);
		expect(fs.existsSync(marker)).toBe(true);
		for (const leave of exits) leave();
		expect(fs.existsSync(marker)).toBe(false);
		await openBeforeHold(
			["--queue", "scripts/a.test.ts"],
			() => {
				heldWith.push(fs.existsSync(marker));
				return Promise.resolve(0);
			},
			{ queueDir },
		);
		expect(heldWith).toEqual([true, false]);
	});
});

describe("a direct run's own read of the memory gate (#8667)", () => {
	const Short = { limb: "memory" as const, mb: 2141, rungMb: 2350 };
	const Part = [SHARED_FLAG, "scripts/a.test.ts"];

	const launch = async (argv: string[], extra: Record<string, unknown>) => {
		const queueDir = path.join(qdir(), "wfc-suite-queue");
		const queueLog = path.join(path.dirname(queueDir), "exits.jsonl");
		const said: string[] = [];
		const { spawnFn, calls } = spawnReturning({ code: 0 });
		const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
		try {
			const code = await main(argv, {
				spawnFn,
				root: repo(),
				fs: fakeFs(),
				out: { write: () => true },
				err: { write: (s: string) => said.push(s) },
				queueDir,
				queueLog,
				...extra,
			});
			return {
				code,
				calls,
				said: said.join(""),
				exits: fs.existsSync(queueLog) ? readJsonl(queueLog) : [],
				marks: ["wfc-suite-queue", "wfc-suite-direct"].flatMap((name) => {
					const dir = path.join(path.dirname(queueDir), name);
					return fs.existsSync(dir) ? fs.readdirSync(dir) : [];
				}),
			};
		} finally {
			stdout.mockRestore();
		}
	};

	it("joins the queue and starts no vitest where memory is under its line", async () => {
		const r = await launch(Part, {
			directGate: () => Short,
			gate: () => Short,
			sleepFn: () => Promise.resolve(),
			timeoutMs: -1,
		});
		expect(r.calls).toHaveLength(0);
		expect(r.code).toBe(SUITE_NOT_RUN_EXIT);
		expect(r.said).toMatch(/MemAvailable 2141 MB.*joining the queue/);
		expect(r.exits).toMatchObject([{ reason: "refused", limb: "memory" }]);
		expect(r.marks).toEqual([]);
	});

	it("drops its direct mark before it waits, and runs once the queue's gate opens", async () => {
		const queueDir = path.join(qdir(), "wfc-suite-queue");
		const held: string[][] = [];
		let short = true;
		const r = await launch(Part, {
			queueDir,
			directGate: () => Short,
			gate: () => (short ? Short : null),
			sleepFn: () => {
				held.push(
					["wfc-suite-queue", "wfc-suite-direct"].filter(
						(name) =>
							fs.readdirSync(path.join(path.dirname(queueDir), name)).length >
							0,
					),
				);
				short = false;
				return Promise.resolve();
			},
		});
		expect(held).toEqual([["wfc-suite-queue"]]);
		expect(r.calls).toHaveLength(1);
	});

	it("starts at once and says nothing where memory is over its line", async () => {
		const queueGate = vi.fn(() => Short);
		const r = await launch(Part, { directGate: () => null, gate: queueGate });
		expect(r.calls).toHaveLength(1);
		expect(queueGate).not.toHaveBeenCalled();
		expect(r.said).not.toMatch(/queue/);
		expect(r.exits).toEqual([]);
	});

	it("starts where the gate denies the unweighed run and opens to its weighed selection", async () => {
		const directGate: DirectGate = (_words, weight) => (weight ? null : Short);
		const r = await launch(Part, { directGate, gate: () => Short });
		expect(r.calls).toHaveLength(1);
		expect(r.exits).toEqual([]);
	});

	it("joins the queue where a bare run's selection is short though named files would have room", async () => {
		const directGate: DirectGate = (_words, weight) => (weight ? Short : null);
		const r = await launch([SHARED_FLAG], {
			directGate,
			prober: {
				probe: () => ({
					source: null,
					argv: [],
					allCached: false,
					weight: { resolvedFiles: 10, wholeSlot: false },
				}),
				emptied: () => null,
			},
			gate: () => Short,
			sleepFn: () => Promise.resolve(),
			timeoutMs: -1,
		});
		expect(r.calls).toHaveLength(0);
		expect(r.said).toContain("joining the queue");
	});

	it("never reads the gate for a whole suite", async () => {
		const directGate = vi.fn(() => Short);
		const r = await launch(WHOLE, { root: wholeRepo(), directGate });
		expect(directGate).not.toHaveBeenCalled();
		expect(r.calls).toHaveLength(1);
	});

	it("starts one of two runs released together where there is room for one", async () => {
		const queueDir = path.join(qdir(), "wfc-suite-queue");
		const spawned: number[] = [];
		const children: ReturnType<typeof parkedChild>[] = [];
		const reads = {
			queueDir,
			alive: () => true,
			ps: () => ({ ok: true as const, rows: [] }),
			treePssKb: () => 0,
			parentOf: () => 1,
		};
		const denied = (climbMb: number) =>
			climbMb > 0 ? { ...Short, climbMb } : null;
		let polls = 0;
		const optionsOf = (pid: number) => {
			const own = { ...reads, pid, self: pid };
			return {
				...own,
				direct: openDirect(Part, own),
				directGate: () => denied(readPeerClimbMb(queueDir, own)),
				gate: denied,
				sleepFn: () => {
					polls++;
					return new Promise((resolve) => setTimeout(resolve, 5));
				},
				spawnFn: () => {
					spawned.push(pid);
					const child = parkedChild();
					children.push(child);
					return child;
				},
			};
		};
		const [a, b] = [optionsOf(9_000_001), optionsOf(9_000_002)];
		const first = launch(Part, a);
		const second = launch(Part, b);
		await waitUntil("one run to start", () => spawned.length === 1);
		const seen = polls;
		await waitUntil("the held run to poll again", () => polls > seen + 2);
		expect(spawned).toHaveLength(1);
		children[0]?.kill();
		await waitUntil("the held run to start", () => spawned.length === 2);
		children[1]?.kill();
		await Promise.all([first, second]);
		expect(new Set(spawned).size).toBe(2);
	});

	it("reads no gate for a lander's run, an Actions run or one under an admitted run", () => {
		const queueDir = path.join(qdir(), "wfc-suite-queue");
		const under = { queueDir, alive: () => true, parentOf: () => 20 };
		expect(directGateFor({}, under)).not.toBeNull();
		expect(directGateFor({ [LANDER_RUN]: "1" }, under)).toBeNull();
		expect(directGateFor({ GITHUB_ACTIONS: "true" }, under)).toBeNull();
		const seat = queueSeat({ queue: { queueDir, pid: 20 } });
		expect(directGateFor({}, under)).not.toBeNull();
		seat.spawned();
		expect(directGateFor({}, under)).toBeNull();
	});

	it("bounds its wait by WFC_DIRECT_WAIT_MS, and by nothing at all under WFC_LOAD_NO_HOLD=1", () => {
		const capped = { WFC_DIRECT_WAIT_MS: "5000" };
		expect(joinTimeout({})).toEqual({});
		expect(joinTimeout(capped)).toEqual({ timeoutMs: 5000 });
		expect(joinTimeout({ ...capped, WFC_LOAD_NO_HOLD: "1" })).toEqual({
			timeoutMs: 0,
		});
	});
});
