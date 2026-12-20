// @vitest-environment node
// full-sweep-only: #5528
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { REAL_PROC } from "./lib/proc-root.mts";
import {
	at,
	commandFromRepo,
	dir,
	liveRun,
	polled,
	refillSandbox,
	run,
	runAsProcess,
	spawnIdleHolder,
	ticked,
	within,
	writeStored,
} from "./lib/refill-loop-run-testkit.ts";

refillSandbox();

describe("a case's end (#4140)", () => {
	const readCmdline = (pid: string) =>
		fs.readFileSync(path.join(REAL_PROC, pid, "cmdline"), "utf8");

	const readPidsNaming = (sandbox: string) =>
		fs.readdirSync(REAL_PROC).filter((name) => {
			if (!/^\d+$/.test(name)) return false;
			try {
				return readCmdline(name).includes(sandbox);
			} catch (err) {
				const { code } = err as NodeJS.ErrnoException;
				if (code === "ENOENT" || code === "ESRCH") return false;
				throw err;
			}
		});

	const failedCases: {
		name: string;
		sandbox: string;
		running: Promise<unknown>;
		upAtThrow: boolean;
		atDeletion?: string[];
	}[] = [];

	const failWithLoopUp = (
		name: string,
		running: Promise<unknown>,
		upAtThrow: boolean,
	) => {
		const failed: (typeof failedCases)[number] = {
			name,
			sandbox: dir,
			running,
			upAtThrow,
		};
		failedCases.push(failed);
		const { rmSync } = fs;
		const spy = vi.spyOn(fs, "rmSync").mockImplementation((...args) => {
			failed.atDeletion = readPidsNaming(failed.sandbox);
			rmSync(...args);
		});
		onTestFinished(() => spy.mockRestore());
		throw new Error("the case fails with its loop up");
	};

	const thrownEarly: { name: string; error: string }[] = [];
	const failsWithLoopUp = (
		name: string,
		body: (
			fail: (running: Promise<unknown>, up: boolean) => never,
		) => Promise<void>,
	) =>
		it.fails(name, async () => {
			const before = failedCases.length;
			try {
				await body((running, up) => failWithLoopUp(name, running, up));
			} catch (err) {
				if (failedCases.length === before)
					thrownEarly.push({ name, error: String(err) });
				throw err;
			}
		});

	const hasTicked = () => {
		try {
			return Boolean(
				JSON.parse(fs.readFileSync(at(".refill-loop-state.json"), "utf8"))
					.lastTick,
			);
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code === "ENOENT") return false;
			throw err;
		}
	};

	failsWithLoopUp("ends a loop started as a child", async (fail) => {
		const running = runAsProcess(0);
		await ticked(1);
		fail(running, readPidsNaming(dir).length > 0);
	});

	failsWithLoopUp("ends a detached loop", async (fail) => {
		writeStored({ paused: { by: "founder", at: 4 } });
		const running = commandFromRepo("start");
		const started = await running;
		if (started.status !== 0)
			throw new Error(`start exited ${started.status}: ${started.stderr}`);
		await polled(hasTicked, "the started loop's first tick");
		fail(running, readPidsNaming(dir).length > 0);
	});

	failsWithLoopUp("ends a loop running in process", async (fail) => {
		const running = run(0);
		await ticked(1);
		fail(running, liveRun === running);
	});

	it("left none of them, each gone before its sandbox", async () => {
		expect(thrownEarly).toEqual([]);
		expect(failedCases.map((f) => f.name)).toEqual([
			"ends a loop started as a child",
			"ends a detached loop",
			"ends a loop running in process",
		]);
		for (const failed of failedCases) {
			expect(failed.upAtThrow).toBe(true);
			expect((await within(failed.running)).done).toBe(true);
			expect(failed.atDeletion).toEqual([]);
			expect(readPidsNaming(failed.sandbox)).toEqual([]);
			expect(fs.existsSync(failed.sandbox)).toBe(false);
		}
	});

	it("leaves a neighbour a stale pidfile names", () => {
		const neighbour = spawnIdleHolder(process.env);
		onTestFinished(() => {
			try {
				expect(readCmdline(String(neighbour.pid))).not.toBe("");
			} finally {
				neighbour.kill("SIGKILL");
			}
		});
		fs.writeFileSync(at(".refill-loop.pid"), String(neighbour.pid));
	});
});
