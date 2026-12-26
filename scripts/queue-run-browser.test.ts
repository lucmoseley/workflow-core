// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { readJsonl } from "./lib/jsonl.js";
import { keptSpawn } from "./lib/kept-spawn.js";
import { chargeMb as launchChargeMb } from "./lib/launch-charge.js";
import { buildMeminfo } from "./lib/meminfo-fake.ts";
import { writePsStub } from "./lib/ps-stub.ts";
import { buildFixture, emptyRepo, tick } from "./lib/queue-run-testkit.ts";
import { rungMb } from "./lib/suite-ladder.js";
import { waitUntil } from "./lib/wait-for.ts";
import { main } from "./queue-run.js";

const PROGRAM = path.resolve(__dirname, "queue-run.js");

const PEAK_MB = 1000;
const RUNG_MB = rungMb(PEAK_MB);

type Fixture = ReturnType<typeof buildFixture>;

const CHECK = ["--browser", "--", "python3", "scripts/check-layout.py", "a"];

const machine = (dir: string, mb: number) => {
	vi.stubEnv("WFC_PS", writePsStub(dir, ["bash -l"], { name: "ps-browser" }));
	const meminfo = path.join(dir, "meminfo");
	fs.writeFileSync(
		meminfo,
		buildMeminfo({ availableMb: mb, swapTotalMb: 0, swapFreeMb: 0 }),
	);
	vi.stubEnv("WFC_MEMINFO", meminfo);
};

const buildOptions = (f: Fixture, extra: object = {}) => {
	const {
		turn: _turn,
		gate: _gate,
		...rest
	} = f.options({
		queueDir: path.join(f.dir, "wfc-browser-queue"),
		browserChargeMb: PEAK_MB,
		browserPeakLog: path.join(f.dir, "browser-peaks.jsonl"),
		inSuite: () => false,
		env: {},
		...extra,
	});
	return rest;
};

const holding = (f: Fixture, queue: string, chargeMb: number) => {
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

const readPeaks = (f: Fixture) =>
	readJsonl(path.join(f.dir, "browser-peaks.jsonl"))?.rows ?? [];

describe("queue-run.js --browser (#8575)", () => {
	it("waits, however long, while memory is under its peak's rung, and starts once there is room", async () => {
		const f = buildFixture();
		machine(f.dir, RUNG_MB - 1);
		const out: string[] = [];
		const wakes: (() => void)[] = [];
		main(
			CHECK,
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
			`held on the memory rung, MemAvailable ${RUNG_MB - 1} MB against ~${RUNG_MB} MB`,
		);
		machine(f.dir, RUNG_MB);
		wakes.pop()?.();
		await tick();
		expect(f.spawned).toHaveLength(1);
		expect(f.spawned[0]).toMatchObject({
			command: "python3",
			args: ["scripts/check-layout.py", "a"],
		});
	});

	it.each(["wfc-suite-queue", "wfc-tsc-queue", "wfc-browser-queue"])(
		"waits for what a launch running in %s has yet to draw, and beside it where both fit",
		async (queue) => {
			const treePssKb = () => 100 * 1024;
			const short = buildFixture();
			machine(short.dir, RUNG_MB + 199);
			holding(short, queue, 300);
			main(CHECK, buildOptions(short, { treePssKb }));
			await tick();
			expect(short.spawned).toEqual([]);
			const room = buildFixture();
			machine(room.dir, RUNG_MB + 200);
			holding(room, queue, 300);
			main(CHECK, buildOptions(room, { treePssKb }));
			await tick();
			expect(room.spawned).toHaveLength(1);
		},
	);

	it("refuses a command that is itself a suite", async () => {
		const f = buildFixture();
		expect(
			await main(
				["--browser", "--", "node", "--test", "a.test.js"],
				buildOptions(f),
			),
		).toBe(2);
		expect(f.err.join("")).toMatch(/this command is a suite/);
		expect(f.spawned).toEqual([]);
	});

	it("runs at once inside a suite, whose price covers it", async () => {
		const f = buildFixture();
		machine(f.dir, 0);
		main(CHECK, buildOptions(f, { inSuite: () => true }));
		await tick();
		expect(f.spawned).toHaveLength(1);
	});

	const runWith = async (extra: object) => {
		const f = buildFixture();
		machine(f.dir, 9000);
		let reads = 0;
		const done = main(
			CHECK,
			buildOptions(f, {
				monoClock: () => 0,
				sampleMs: 1,
				treeSample: () => {
					reads += 1;
					return { kb: (reads === 2 ? 700 : 300) * 1024, pids: [1, 2] };
				},
				isBrowser: (pid: number) => pid === 2,
				...extra,
			}),
		);
		await tick();
		const { child } = f.spawned[0] as Fixture["spawned"][number];
		Object.assign(child, { pid: 1 }).emit("spawn");
		await waitUntil("a third sample", () => expect(reads).toBeGreaterThan(2));
		child.emit("exit", 1, null);
		expect(await done).toBe(1);
		return f;
	};

	it("records its process tree's peak against the check, whatever its verdict, and no queue-exit line", async () => {
		const f = await runWith({ sessionId: null });
		expect(readPeaks(f)).toEqual([
			{
				at: expect.any(String),
				session: null,
				check: "check-layout.py",
				chargeMb: PEAK_MB,
				command: "python3 scripts/check-layout.py a",
				waitS: 0,
				peakMb: 700,
				code: 1,
				wallS: expect.any(Number),
			},
		]);
		expect(f.readLog()).toEqual([]);
	});

	it("records nothing for a run that opened no browser", async () => {
		expect(readPeaks(await runWith({ isBrowser: () => false }))).toEqual([]);
	});

	it("says so and records nothing where the run's memory would not read", async () => {
		const f = buildFixture();
		machine(f.dir, 9000);
		const done = main(
			CHECK,
			buildOptions(f, {
				treeSample: () => {
					throw new Error("EACCES");
				},
			}),
		);
		await tick();
		const { child } = f.spawned[0] as Fixture["spawned"][number];
		Object.assign(child, { pid: 1 }).emit("spawn");
		child.emit("exit", 0, null);
		expect(await done).toBe(0);
		expect(f.err.join("")).toContain(
			"check-layout.py's memory peak was not recorded (EACCES)",
		);
		expect(readPeaks(f)).toEqual([]);
	});

	it("starts where free memory will not read", async () => {
		const f = buildFixture();
		machine(f.dir, 0);
		vi.stubEnv("WFC_MEMINFO", path.join(f.dir, "absent"));
		main(CHECK, buildOptions(f));
		await tick();
		expect(f.spawned).toHaveLength(1);
	});

	it("runs at once, joining no queue, inside another browser check", async () => {
		const f = buildFixture();
		machine(f.dir, 0);
		const outer = path.join(f.dir, "wfc-suite-queue-20.json");
		fs.writeFileSync(
			outer,
			JSON.stringify({ pid: 20, at: 0, admitted: true, spawned: true }),
		);
		main(
			CHECK,
			buildOptions(f, {
				env: { WFC_BROWSER_SLOT: outer },
				pid: 30,
				parentOf: (pid: number) => (pid === 30 ? 20 : 1),
				alive: () => true,
			}),
		);
		await tick();
		expect(f.spawned).toHaveLength(1);
		expect(fs.existsSync(path.join(f.dir, "wfc-browser-queue"))).toBe(false);
	});

	it("as a program, runs from an environment naming no session", () => {
		const f = buildFixture();
		machine(f.dir, rungMb(launchChargeMb({ kind: "browser" })));
		const host = emptyRepo.instantiate(path.join(f.dir, "host"));
		const { PATH, WFC_PS, WFC_MEMINFO } = process.env;
		const r = keptSpawn("boundary").spawnSync(
			process.execPath,
			[PROGRAM, "--browser", "--", "node", "-e", "process.exit(7)"],
			{
				cwd: host,
				encoding: "utf8",
				// guess, #8575
				timeout: 20_000,
				env: {
					PATH,
					HOME: f.dir,
					TMPDIR: f.dir,
					CLAUDE_PROJECT_DIR: host,
					CLAUDE_CONFIG_DIR: path.join(f.dir, "config"),
					WFC_PS,
					WFC_MEMINFO,
				},
			},
		);
		expect(r.stderr).toBe("");
		expect(r.status).toBe(7);
	});
});
