// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { noop } from "./lib/noop.js";
import {
	isolateEach,
	parkedChild,
	repo,
	SHARED_FLAG,
	sink,
	WHOLE,
} from "./lib/run-vitest-testkit.ts";
import { CEILING_CLOSE, CEILING_MS } from "./lib/suite-ceiling.js";
import { readFailures } from "./lib/test-pass-marker.js";
import { main } from "./run-vitest.js";

isolateEach();

const CEILING_ENV = "WFC_SUITE_CEILING_MS";

describe("the suite ceiling", () => {
	async function run(
		root: string,
		child: ReturnType<typeof parkedChild>,
		opts: { stall: number; ceiling: number; inflightFile?: string },
		argv = WHOLE,
	) {
		const err = sink();
		const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
		try {
			const code = await main(argv, {
				spawnFn: () => child,
				root,
				err,
				...opts,
			});
			return { code, said: err.text.join("") };
		} finally {
			stdout.mockRestore();
		}
	}

	function printingChild() {
		const child = parkedChild();
		const dots = setInterval(() => child.stdout.write("."), 5);
		child.on("close", () => clearInterval(dots));
		return child;
	}

	it("kills a run that keeps printing past it and fails it, its report naming the ceiling and that no setting raises it", async () => {
		const root = repo();
		const child = printingChild();

		const { code, said } = await run(root, child, {
			stall: 60_000,
			ceiling: 100,
		});

		expect(child.signals).toEqual(["SIGKILL"]);
		expect(code).toBe(1);
		expect(said).toMatch(
			/SUITE CEILING — killed \d+\.\ds after vitest spawned, at the 0\.1s ceiling \(#2667\)/,
		);
		expect(said).toContain(CEILING_CLOSE.join("\n"));
		expect(said).not.toContain("SUITE STALLED");
	});

	it("names the files in flight, then those never started, then how many finished", async () => {
		const root = repo();
		const at = path.join(root, "run.inflight.json");
		const [a, b, c, d] = ["a", "b", "c", "d"].map((n) =>
			path.join(root, `${n}.test.ts`),
		);
		fs.writeFileSync(
			at,
			JSON.stringify({
				open: [{ module: b, stage: "running its tests" }],
				finished: [a],
				scheduled: [a, b, c, d],
			}),
		);

		const { said } = await run(root, printingChild(), {
			stall: 60_000,
			ceiling: 50,
			inflightFile: at,
		});

		const order = [
			"b.test.ts — running its tests",
			"Never started: 2",
			"c.test.ts",
			"d.test.ts",
			"Finished: 1 file(s).",
		].map((line) => said.indexOf(line));
		expect(order.every((i) => i >= 0)).toBe(true);
		expect([...order].sort((x, y) => x - y)).toEqual(order);
	});

	it("says so where no schedule was recorded, rather than naming none", async () => {
		const { said } = await run(repo(), printingChild(), {
			stall: 60_000,
			ceiling: 50,
		});

		expect(said).toContain("No schedule was recorded");
	});

	it("writes no certificate and one fail record of its own kind", async () => {
		const root = repo();
		const at = path.join(root, "run.inflight.json");
		const slow = path.join(root, "slow.test.ts");
		const left = path.join(root, "left.test.ts");
		fs.writeFileSync(
			at,
			JSON.stringify({
				open: [{ module: slow, stage: "loading" }],
				finished: [],
				scheduled: [slow, left],
			}),
		);

		await run(root, printingChild(), {
			stall: 60_000,
			ceiling: 50,
			inflightFile: at,
		});

		const reds = readFailures({ root });
		expect(reds).toHaveLength(1);
		expect(reds[0]).toMatchObject({
			ceilingKill: true,
			ceilingMs: 50,
			inflight: [{ module: slow, stage: "loading" }],
			finished: [],
			neverStarted: [left],
		});
		expect(reds[0].stalled).toBeUndefined();
		expect(reds[0].scope).toEqual({
			full: "flag",
			fullCause: "coverage",
			resolvedFiles: 0,
		});
		expect(typeof reds[0].startedAt).toBe("string");
		expect(typeof reds[0].durationMs).toBe("number");
		expect(reds[0].argv).toEqual(expect.any(Array));
		expect(reds[0].machine).toMatchObject({ load1: expect.anything() });
	});

	it("records a whole run's `full` in its kill's scope (#3237, #5875)", async () => {
		const root = repo();
		await run(root, printingChild(), { stall: 60_000, ceiling: 50 }, [
			"--full=push-gate",
			SHARED_FLAG,
		]);

		const reds = readFailures({ root });
		expect(reds).toHaveLength(1);
		expect(reds[0]).toMatchObject({
			ceilingKill: true,
			scope: { full: "flag" },
		});
	});

	it("settles at 1 where `close` never arrives, and lets go of the pipes", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
		const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
		const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
		const child = parkedChild();
		child.kill = (signal = "SIGTERM") => {
			child.signals.push(signal);
			return true;
		};
		try {
			const done = main(WHOLE, {
				spawnFn: () => child,
				root: repo(),
				stall: 0,
				ceiling: 50,
			});
			await vi.advanceTimersByTimeAsync(50 + 10_000);

			expect(await done).toBe(1);
			expect([child.stdout.destroyed, child.stderr.destroyed]).toEqual([
				true,
				true,
			]);
		} finally {
			vi.useRealTimers();
			stderr.mockRestore();
			stdout.mockRestore();
		}
	});

	it("leaves the silence watchdog firing first on a silent run", async () => {
		const root = repo();

		const { code, said } = await run(root, parkedChild(), {
			stall: 20,
			ceiling: 60_000,
		});

		expect(code).toBe(1);
		expect(said).toContain("SUITE STALLED");
		expect(said).not.toContain("SUITE CEILING");
		expect(readFailures({ root })).toMatchObject([{ stalled: true }]);
	});

	it("still kills a silent run where the watchdog is off", async () => {
		const child = parkedChild();

		const { code, said } = await run(repo(), child, { stall: 0, ceiling: 50 });

		expect(child.signals).toEqual(["SIGKILL"]);
		expect(code).toBe(1);
		expect(said).toContain("SUITE CEILING");
	});

	describe("from the environment", () => {
		async function killedAfter(ms: number) {
			vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
			const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
			const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
			const child = parkedChild();
			let spawned: () => void = noop;
			const up = new Promise<void>((resolve) => {
				spawned = resolve;
			});
			const root = repo();
			try {
				const done = main(WHOLE, {
					spawnFn: () => {
						spawned();
						return child;
					},
					root,
					stall: 0,
					inflightFile: path.join(root, "run.inflight.json"),
				});
				await up;
				await vi.advanceTimersByTimeAsync(ms);
				const killed = child.signals.length > 0;
				if (!killed) child.emit("close", 0);
				await done;
				return killed;
			} finally {
				vi.useRealTimers();
				stderr.mockRestore();
				stdout.mockRestore();
			}
		}

		it("takes a lower value", async () => {
			vi.stubEnv(CEILING_ENV, "1000");
			expect(await killedAfter(999)).toBe(false);
			expect(await killedAfter(1000)).toBe(true);
		});

		it.each([String(CEILING_MS * 2), "0", "fourteen minutes", "-1"])(
			"keeps the ceiling in force against %s",
			async (value) => {
				vi.stubEnv(CEILING_ENV, value);
				expect(await killedAfter(CEILING_MS - 1)).toBe(false);
				expect(await killedAfter(CEILING_MS)).toBe(true);
			},
		);
	});
});
