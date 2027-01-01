// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { buildMeminfo, MACHINE_CAP_MB } from "./lib/meminfo-fake.ts";
import { writePsStub } from "./lib/ps-stub.ts";
import { buildFixture, tick } from "./lib/queue-run-testkit.ts";
import {
	DRAW_MARGIN_MB,
	EARLYOOM_FLOOR_MB,
	rungMb,
} from "./lib/suite-ladder.js";
import { main } from "./queue-run.js";

const CAP_MB = 6000;
const RUNG_MB = rungMb(CAP_MB);
const LARGEST_MB =
	Math.floor((MACHINE_CAP_MB - EARLYOOM_FLOOR_MB) / 50) * 50 -
	EARLYOOM_FLOOR_MB -
	DRAW_MARGIN_MB;

const JOB = ["--large", String(CAP_MB), "--", "python3", "cut.py", "a"];

type Fixture = ReturnType<typeof buildFixture>;

const stubMachineMemory = (dir: string, mb: number) => {
	vi.stubEnv("WFC_PS", writePsStub(dir, ["bash -l"], { name: "ps-large" }));
	const meminfo = path.join(dir, "meminfo");
	fs.writeFileSync(
		meminfo,
		buildMeminfo({
			availableMb: mb,
			swapTotalMb: 0,
			swapFreeMb: 0,
		}),
	);
	vi.stubEnv("WFC_MEMINFO", meminfo);
};

const buildOptions = (f: Fixture, extra: object = {}) => {
	const {
		turn: _turn,
		gate: _gate,
		...rest
	} = f.options({
		queueDir: path.join(f.dir, "wfc-large-queue"),
		largeScope: true,
		inSuite: () => false,
		env: {},
		...extra,
	});
	return rest;
};

const writeRunningLaunch = (f: Fixture, queue: string, chargeMb: number) => {
	const dir = path.join(f.dir, queue);
	fs.mkdirSync(dir, { recursive: true });
	fs.writeFileSync(
		path.join(dir, `wfc-suite-queue-${process.ppid}.json`),
		JSON.stringify({
			pid: process.ppid,
			at: 1,
			admitted: true,
			spawned: true,
			chargeMb,
		}),
	);
};

const runJob = async (report: string, code: number) => {
	const f = buildFixture();
	stubMachineMemory(f.dir, 9000);
	const done = main(JOB, buildOptions(f));
	await tick();
	const run = f.spawned[0];
	run?.child.emit("spawn");
	run?.child.stdio[3]?.emit("data", report);
	run?.child.emit("exit", code, null);
	return { code: await done, said: f.err.join("") };
};

describe("queue-run.js --large (#8747)", () => {
	it("runs the command in a scope of its own under the named cap, swap barred", async () => {
		const f = buildFixture();
		stubMachineMemory(f.dir, 9000);
		main(JOB, buildOptions(f));
		await tick();
		const { command, args } = f.spawned[0] ?? { command: "", args: [] };
		expect(command).toMatch(/systemd-run$/);
		expect(args).toEqual(
			expect.arrayContaining([
				"--user",
				"--scope",
				`MemoryMax=${CAP_MB}M`,
				"MemorySwapMax=0",
				"OOMPolicy=continue",
			]),
		);
		expect(args.slice(-3)).toEqual(["python3", "cut.py", "a"]);
	});

	it("waits under the cap's rung, says how much room is short, and starts once there is room", async () => {
		const f = buildFixture();
		stubMachineMemory(f.dir, RUNG_MB - 1);
		const out: string[] = [];
		const wakes: (() => void)[] = [];
		main(
			JOB,
			buildOptions(f, {
				sessionId: null,
				timeoutMs: -1,
				out: { write: (s: string) => out.push(s) },
				sleepFn: () => new Promise<void>((wake) => wakes.push(wake)),
			}),
		);
		await tick();
		expect(f.spawned).toEqual([]);
		expect(out.join("")).toContain(
			`MemAvailable ${RUNG_MB - 1} MB against ~${RUNG_MB} MB`,
		);
		stubMachineMemory(f.dir, RUNG_MB);
		wakes.pop()?.();
		await tick();
		expect(f.spawned).toHaveLength(1);
	});

	it.each(["wfc-suite-queue", "wfc-tsc-queue", "wfc-browser-queue"])(
		"waits for what a launch running in %s has yet to draw",
		async (queue) => {
			const treePssKb = () => 100 * 1024;
			const short = buildFixture();
			stubMachineMemory(short.dir, RUNG_MB + 199);
			writeRunningLaunch(short, queue, 300);
			main(JOB, buildOptions(short, { treePssKb }));
			await tick();
			expect(short.spawned).toEqual([]);
			const room = buildFixture();
			stubMachineMemory(room.dir, RUNG_MB + 200);
			writeRunningLaunch(room, queue, 300);
			main(JOB, buildOptions(room, { treePssKb }));
			await tick();
			expect(room.spawned).toHaveLength(1);
		},
	);

	it("waits for a large job already running, however much room there is", async () => {
		const f = buildFixture();
		stubMachineMemory(f.dir, 9000);
		writeRunningLaunch(f, "wfc-large-queue", 100);
		main(JOB, buildOptions(f));
		await tick();
		expect(f.spawned).toEqual([]);
	});

	it("prints the measured peak and exit status", async () => {
		const { code, said } = await runJob(`${4096 * 1024 ** 2}\noom_kill 0\n`, 0);
		expect(code).toBe(0);
		expect(said).toContain(`exited 0, peak 4096 MB under its ${CAP_MB} MB cap`);
		expect(said).not.toContain("the cap killed");
	});

	it("says output may be incomplete where the job outlived the cap's kill", async () => {
		const { said } = await runJob(`${CAP_MB * 1024 ** 2}\noom_kill 1\n`, 0);
		expect(said).toContain("its output may be incomplete");
	});

	it("names the cap as the cause where it killed the job", async () => {
		const { code, said } = await runJob(
			`${CAP_MB * 1024 ** 2}\noom_kill 1\n`,
			137,
		);
		expect(code).toBe(137);
		expect(said).toContain("the cap killed it");
		expect(said).toContain("higher cap");
	});

	it.each([
		["empty", ["--large=", "--", "python3", "c.py"], "not ''"],
		["unreadable", ["--large", "6G", "--", "python3", "c.py"], "not '6G'"],
		["infinite", ["--large", "infinity", "--", "c"], "not 'infinity'"],
		["zero", ["--large", "0", "--", "python3", "cut.py"], "not '0'"],
	])("refuses a %s cap", async (_what, argv, message) => {
		const f = buildFixture();
		stubMachineMemory(f.dir, 9000);
		expect(await main(argv, buildOptions(f))).toBe(2);
		expect(f.err.join("")).toContain(message);
		expect(f.spawned).toEqual([]);
	});

	it("refuses a cap the machine could never admit, naming the largest it could", async () => {
		const f = buildFixture();
		stubMachineMemory(f.dir, 9000);
		const argv = ["--large", String(LARGEST_MB + 1), "--", "python3", "c.py"];
		expect(await main(argv, buildOptions(f))).toBe(2);
		expect(f.err.join("")).toContain(`${LARGEST_MB} MB`);
		expect(f.spawned).toEqual([]);
	});

	it("refuses where no user scope can carry the cap", async () => {
		const f = buildFixture();
		stubMachineMemory(f.dir, 9000);
		expect(await main(JOB, buildOptions(f, { largeScope: false }))).toBe(2);
		expect(f.err.join("")).toContain("no user scope answers");
		expect(f.spawned).toEqual([]);
	});

	it("refuses a command that is itself a suite", async () => {
		const f = buildFixture();
		stubMachineMemory(f.dir, 9000);
		const argv = ["--large", "5000", "--", "node", "--test", "a.test.js"];
		expect(await main(argv, buildOptions(f))).toBe(2);
		expect(f.err.join("")).toMatch(/this command is a suite/);
		expect(f.spawned).toEqual([]);
	});
});
