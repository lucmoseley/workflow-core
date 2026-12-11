// @vitest-environment node

import type { ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ignoreFailure } from "./caught.js";
import { LOOKBACK_MS } from "./incident-tickets.js";
import { keptSpawn } from "./kept-spawn.js";
import {
	claimFile,
	heldUntil,
	MEMORY_ENV,
	readRunAdmission,
	readRunFiles,
	readRunMemory,
	startSampler,
} from "./run-memory.js";

const STAND_IN = `
const { fork } = require("node:child_process");
const mb = Number(process.argv[2] ?? 0);
const held = Buffer.alloc(mb * 1024 * 1024, 1);
if (process.argv[3] === "main") {
	const big = fork(__filename, ["96"], { stdio: ["ignore", "pipe", "inherit", "ipc"] });
	const small = fork(__filename, ["8"], { stdio: ["ignore", "pipe", "inherit", "ipc"] });
	let ready = 0;
	for (const c of [big, small]) c.on("message", () => { if (++ready === 2) console.log(JSON.stringify({ big: big.pid, small: small.pid })); });
} else process.send?.("up");
setInterval(() => held[0], 1000);
`;

let dir: string;
let main: ChildProcess | null = null;
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "run-memory-"));
});
afterEach(() => {
	const pid = main?.pid;
	if (pid) ignoreFailure(() => process.kill(-pid, "SIGKILL"));
	main = null;
	fs.rmSync(dir, { recursive: true, force: true });
});

async function startTree(): Promise<{
	main: number;
	big: number;
	small: number;
}> {
	const script = path.join(dir, "stand-in.js");
	fs.writeFileSync(script, STAND_IN);
	main = keptSpawn("concurrent").spawn(
		process.execPath,
		[script, "4", "main"],
		{
			stdio: ["ignore", "pipe", "inherit"],
			detached: true,
		},
	);
	const line = await new Promise<string>((resolve, reject) => {
		main?.stdout?.once("data", (b: Buffer) => resolve(b.toString()));
		main?.once("exit", () => reject(new Error("stand-in exited")));
	});
	return { main: Number(main.pid), ...JSON.parse(line) };
}

const launch = {
	session: "abcd1234-0000",
	kind: "named",
	argv: ["scripts/a.test.ts"],
	files: ["scripts/a.test.ts"],
	fileCount: 1,
	repo: "workflow-core",
};

const clock = (start = Date.parse("2026-11-14T00:00:00Z")) => {
	let t = start;
	return {
		now: () => t,
		step: (ms: number) => {
			t += ms;
		},
	};
};

describe("startSampler (#5183)", () => {
	it("records the wrapper, main and worker pids, the four peaks and the largest worker's file", async () => {
		const tree = await startTree();
		const store = path.join(dir, "store");
		const sampler = startSampler(launch, {
			dir: store,
			intervalMs: 60_000,
			bootId: "b-1",
		});
		sampler.setMain(tree.main);
		claimFile(path.join(dir, "scripts/big.test.ts"), {
			cwd: dir,
			env: { [MEMORY_ENV]: sampler.file },
			pid: tree.big,
		});
		sampler.sample();
		const got = sampler.stop();

		expect(got.pids).toEqual({
			wrapper: process.pid,
			main: tree.main,
			workers: expect.arrayContaining([tree.big, tree.small]),
		});
		expect(got.peaksMiB.worker).toBeGreaterThanOrEqual(90);
		expect(got.peaksMiB.main).toBeGreaterThan(0);
		expect(got.peaksMiB.wrapper).toBeGreaterThan(0);
		expect(got.peaksMiB.sum).toBeGreaterThanOrEqual(
			got.peaksMiB.worker + got.peaksMiB.main,
		);
		expect(got.workerFile).toBe("scripts/big.test.ts");
		expect(got.filePeaksMiB).toEqual({
			"scripts/big.test.ts": got.peaksMiB.worker,
		});

		const { runs, why } = readRunFiles(store);
		expect(why).toBeNull();
		expect(runs[0]).toMatchObject({
			...launch,
			bootId: "b-1",
			pids: got.pids,
			endedAt: expect.any(String),
		});
		expect(fs.existsSync(`${sampler.file}.files`)).toBe(false);
		expect(readRunMemory({ [MEMORY_ENV]: sampler.file })).toEqual(got);
	});

	it("writes the wrapper's pid at the start, before any spawn a kill could cut short, and the launch once planned", () => {
		const store = path.join(dir, "store");
		const sampler = startSampler(
			{ ...launch, kind: "queued", files: [], fileCount: 0 },
			{ dir: store, intervalMs: 60_000, bootId: null },
		);
		const read = () => readRunFiles(store).runs[0];
		expect(read().pids).toEqual({
			wrapper: process.pid,
			main: null,
			workers: [],
		});
		expect(read().endedAt).toBeUndefined();
		sampler.setLaunch(launch);
		expect(read()).toMatchObject(launch);
		sampler.stop();
	});

	it("lists a worker gone between two samples off its claim, seen once", () => {
		const store = path.join(dir, "store");
		const sampler = startSampler(launch, {
			dir: store,
			intervalMs: 60_000,
		});
		claimFile(path.join(dir, "a.test.ts"), {
			cwd: dir,
			env: { [MEMORY_ENV]: sampler.file },
			pid: 999_999_998,
		});
		sampler.sample();
		const { runs } = readRunFiles(store);
		expect(runs[0].pids.workers).toEqual([999_999_998]);
		expect(heldUntil(runs[0], 999_999_998)?.role).toBe("worker");
		sampler.stop();
	});

	it("keys each claimed file to its worker's peak, the higher where two pids ran it, both where one pid ran two, and null where no sample read its pid (#7781)", async () => {
		const tree = await startTree();
		const sampler = startSampler(launch, {
			dir: path.join(dir, "store"),
			intervalMs: 60_000,
		});
		sampler.setMain(tree.main);
		const claim = (file: string, pid: number) =>
			claimFile(path.join(dir, file), {
				cwd: dir,
				env: { [MEMORY_ENV]: sampler.file },
				pid,
			});
		claim("both.test.ts", tree.big);
		claim("both.test.ts", tree.small);
		claim("light.test.ts", tree.main);
		sampler.sample();
		claim("gone.test.ts", 999_999_998);
		claim("after.test.ts", tree.main);
		const killed = sampler.current();
		const beforeStop = readRunMemory({ [MEMORY_ENV]: sampler.file });
		const got = sampler.stop();

		const light = got.peaksMiB.main;
		const expected = {
			"both.test.ts": got.peaksMiB.worker,
			"light.test.ts": light,
			"after.test.ts": light,
			"gone.test.ts": null,
		};
		expect(got.filePeaksMiB).toEqual(expected);
		expect(light).toBeLessThan(got.peaksMiB.worker);
		expect(killed.filePeaksMiB).toEqual(expected);
		expect(beforeStop?.filePeaksMiB).toEqual(expected);
	});

	it("discards the file of a wrapper that spawned nothing", () => {
		const store = path.join(dir, "store");
		startSampler(launch, { dir: store, intervalMs: 60_000 }).discard();
		expect(readRunFiles(store).runs).toEqual([]);
	});

	it("sweeps a run file older than the retention on the next start", () => {
		const store = path.join(dir, "store");
		fs.mkdirSync(store);
		const old = path.join(store, "1-1.json");
		fs.writeFileSync(old, "{}");
		const past = (Date.now() - 30 * 24 * 60 * 60 * 1000) / 1000;
		fs.utimesSync(old, past, past);
		startSampler(launch, { dir: store, intervalMs: 60_000 }).stop();
		expect(fs.existsSync(old)).toBe(false);
		expect(readRunFiles(store).runs).toHaveLength(1);
	});

	it("keeps a run file as old as incident-tickets.js's lookback", () => {
		const store = path.join(dir, "store");
		fs.mkdirSync(store);
		const kept = path.join(store, "1-1.json");
		fs.writeFileSync(kept, "{}");
		const past = (Date.now() - LOOKBACK_MS + 60_000) / 1000;
		fs.utimesSync(kept, past, past);
		startSampler(launch, { dir: store, intervalMs: 60_000 }).stop();
		expect(fs.existsSync(kept)).toBe(true);
	});

	it("says why where a run file will not parse, never dropping it silently", () => {
		const store = path.join(dir, "store");
		fs.mkdirSync(store);
		fs.writeFileSync(path.join(store, "1-1.json"), "{");
		expect(readRunFiles(store).why).toMatch(/^the test run store: 1-1\.json: /);
	});

	it("reads no memory and no admission from a run file without pids and peaks", () => {
		const file = path.join(dir, "run.json");
		fs.writeFileSync(file, JSON.stringify({ admission: { mode: "peak" } }));
		const env = { [MEMORY_ENV]: file };
		expect(readRunMemory(env)).toBeNull();
		expect(readRunAdmission(env)).toBeNull();
	});
});

describe("heldUntil (#5183)", () => {
	it("holds the wrapper and main to the last sample, and a worker to its own last sighting", () => {
		const store = path.join(dir, "store");
		const c = clock();
		const sampler = startSampler(launch, {
			dir: store,
			intervalMs: 60_000,
			now: c.now,
		});
		sampler.setMain(999_999_997);
		const start = c.now();
		c.step(30_000);
		sampler.sample();
		const [run] = readRunFiles(store).runs;
		expect(heldUntil(run, process.pid)).toEqual({
			role: "wrapper",
			until: start + 30_000 + 2000,
		});
		expect(heldUntil(run, 999_999_997)?.role).toBe("main");
		expect(heldUntil(run, 4)).toBeNull();
		sampler.discard();
	});
});
