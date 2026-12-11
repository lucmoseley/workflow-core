// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { noop } from "./lib/noop.js";
import {
	isolateEach,
	parkedChild,
	repo,
	sink,
	WHOLE,
} from "./lib/run-vitest-testkit.ts";
import { readFailures } from "./lib/test-pass-marker.js";
import { main } from "./run-vitest.js";

isolateEach();

describe("the stall watchdog", () => {
	async function parked(root: string, inflightFile?: string) {
		const child = parkedChild();
		const err = sink();
		const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
		try {
			const code = await main(WHOLE, {
				spawnFn: () => child,
				root,
				stall: 20,
				err,
				...(inflightFile ? { inflightFile } : {}),
			});
			return { code, said: err.text.join(""), child };
		} finally {
			stdout.mockRestore();
		}
	}

	it("kills a run that has emitted nothing, and fails it as SUITE STALLED", async () => {
		const root = repo();

		const { code, said, child } = await parked(root);

		expect(child.signals).toEqual(["SIGKILL"]);
		expect(code).toBe(1);
		expect(said).toContain("SUITE STALLED");
	});

	it("names the module that started and never finished", async () => {
		const root = repo();
		const at = path.join(root, "run.inflight.json");
		fs.writeFileSync(
			at,
			JSON.stringify({
				open: [
					{
						module: path.join(root, "slow.test.ts"),
						stage: "running its tests",
					},
				],
				finished: [],
			}),
		);

		const { said } = await parked(root, at);

		expect(said).toContain("slow.test.ts — running its tests");
	});

	it("calls a stall past the summary a teardown stall, naming its step (#7658)", async () => {
		const root = repo();
		const at = path.join(root, "run.inflight.json");
		fs.writeFileSync(
			at,
			JSON.stringify({
				open: [],
				finished: [path.join(root, "a.test.ts")],
				scheduled: [path.join(root, "a.test.ts")],
				teardown: "recording pass-store rows (vitest-tree-watch.ts)",
			}),
		);

		const { code, said } = await parked(root, at);

		expect(code).toBe(1);
		expect(said).toContain(
			"the stall is in teardown, after the summary, at: recording pass-store rows (vitest-tree-watch.ts)",
		);
		expect(said).toContain("blocking syscall in the step above");
		expect(said).not.toContain("before the first");
		expect(readFailures({ root })[0]).toMatchObject({
			stalled: true,
			inflight: [],
			teardown: "recording pass-store rows (vitest-tree-watch.ts)",
		});
	});

	it("places a stall after every file but before teardown between the two (#7658)", async () => {
		const root = repo();
		const at = path.join(root, "run.inflight.json");
		fs.writeFileSync(
			at,
			JSON.stringify({ open: [], finished: [path.join(root, "a.test.ts")] }),
		);

		const { said } = await parked(root, at);

		expect(said).toContain("between the last file and the");
		expect(said).not.toContain("before the first");
	});

	it("says so plainly when nothing was recorded, rather than implying an empty run", async () => {
		const root = repo();

		const { said } = await parked(root);

		expect(said).toContain("No module was recorded as in flight");
	});

	it("points at the blocking call rather than at worker settings", async () => {
		const root = repo();

		const { said } = await parked(root);

		expect(said).toContain("STOPPED run, not a slow one");
		expect(said).toContain("WFC_TEST_STALL_MS");
	});

	it("does not fire while the child is still producing output", async () => {
		const root = repo();
		const child = parkedChild();
		const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
		const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
		const beat = setInterval(() => child.stdout.write("."), 25);
		const run = main(WHOLE, { spawnFn: () => child, root, stall: 400 });
		await new Promise((r) => setTimeout(r, 120));
		clearInterval(beat);
		const midway = [...child.signals];
		child.stdout.end();
		child.stderr.end();
		child.emit("close", 0);
		const code = await run;
		stderr.mockRestore();
		stdout.mockRestore();

		expect(midway).toEqual([]);
		expect(code).toBe(0);
	});

	it("fails a stalled run even where the child reports success", async () => {
		const root = repo();
		const child = parkedChild();
		child.kill = () => {
			child.signals.push("SIGKILL");
			child.stdout.end();
			child.stderr.end();
			child.emit("close", 0);
			return true;
		};
		const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
		const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
		const code = await main(WHOLE, {
			spawnFn: () => child,
			root,
			stall: 20,
		});
		stderr.mockRestore();
		stdout.mockRestore();

		expect(code).toBe(1);
	});

	// guess: several beats per stall window, enough windows to outlast one by far, #5892
	const BeatMs = 25;
	const StallMs = 4 * BeatMs;

	function beating(stall: number, beatFor: number) {
		const root = repo();
		const at = path.join(root, "run.inflight.json");
		fs.writeFileSync(at, JSON.stringify({ open: [], finished: [] }));
		const child = parkedChild();
		const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
		const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
		const beat = setInterval(() => {
			const t = new Date();
			fs.utimesSync(at, t, t);
		}, BeatMs);
		const quiet = setTimeout(() => clearInterval(beat), beatFor);
		const run = main(WHOLE, {
			spawnFn: () => child,
			root,
			stall,
			inflightFile: at,
		});
		const done = () => {
			clearInterval(beat);
			clearTimeout(quiet);
			stderr.mockRestore();
			stdout.mockRestore();
		};
		return { child, run, done };
	}

	async function onFakeClock(body: () => Promise<void>) {
		vi.useFakeTimers({
			toFake: [
				"setTimeout",
				"clearTimeout",
				"setInterval",
				"clearInterval",
				"Date",
			],
		});
		try {
			await body();
		} finally {
			vi.useRealTimers();
		}
	}

	it("does not fire while the in-flight record keeps being touched", () =>
		onFakeClock(async () => {
			const sampleAt = 12 * StallMs;
			const { child, run, done } = beating(StallMs, sampleAt + StallMs);
			await vi.advanceTimersByTimeAsync(sampleAt);
			const midway = [...child.signals];
			child.stdout.end();
			child.stderr.end();
			child.emit("close", 0);
			const code = await run;
			done();

			expect(midway).toEqual([]);
			expect(code).toBe(0);
		}));

	it("still fires once the beats stop", () =>
		onFakeClock(async () => {
			const beatFor = 3 * StallMs;
			const { child, run, done } = beating(StallMs, beatFor);
			await vi.advanceTimersByTimeAsync(beatFor - 1);
			const midway = [...child.signals];
			await vi.advanceTimersByTimeAsync(2 * StallMs);
			const code = await run;
			done();

			expect(midway).toEqual([]);
			expect(child.signals).toEqual(["SIGKILL"]);
			expect(code).toBe(1);
		}));

	it("says so when the kill cannot be recorded, rather than reading as no kill", async () => {
		const root = repo();
		fs.mkdirSync(path.join(root, ".claude", "tmp"), { recursive: true });
		fs.writeFileSync(path.join(root, ".claude", "tmp", "markers"), "");

		const { code, said } = await parked(root);

		expect(code).toBe(1);
		expect(said).toContain("This kill was not recorded");
	});

	it("records the kill as a stalled red, naming what was in flight and what finished", async () => {
		const root = repo();
		const at = path.join(root, "run.inflight.json");
		const slow = path.join(root, "slow.test.ts");
		const done = path.join(root, "done.test.ts");
		fs.writeFileSync(
			at,
			JSON.stringify({
				open: [{ module: slow, stage: "running its tests" }],
				finished: [done],
			}),
		);

		await parked(root, at);

		const reds = readFailures({ root });
		expect(reds).toHaveLength(1);
		expect(reds[0]).toMatchObject({
			stalled: true,
			stallMs: 20,
			inflight: [{ module: slow, stage: "running its tests" }],
			finished: [done],
		});
		expect(reds[0].scope).toEqual({
			full: true,
			fullCause: "coverage",
			resolvedFiles: 0,
		});
	});

	it("is disabled by a zero ceiling", async () => {
		const root = repo();
		const child = parkedChild();
		const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
		const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
		const run = main(WHOLE, { spawnFn: () => child, root, stall: 0 });
		await new Promise((r) => setTimeout(r, 120));
		const midway = [...child.signals];
		child.stdout.end();
		child.stderr.end();
		child.emit("close", 0);
		await run;
		stderr.mockRestore();
		stdout.mockRestore();

		expect(midway).toEqual([]);
	});
});

describe("the stall ceiling from the environment", () => {
	const stallEnv = "WFC_TEST_STALL_MS";
	const defaultMs = 300_000;
	let said = "";

	async function killedAfter(ms: number) {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
		const err = sink();
		const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
		const child = parkedChild();
		let spawned: () => void = noop;
		const up = new Promise<void>((resolve) => {
			spawned = resolve;
		});
		const root = repo();
		try {
			const run = main(WHOLE, {
				spawnFn: () => {
					spawned();
					return child;
				},
				root,
				inflightFile: path.join(root, "run.inflight.json"),
				err,
			});
			await up;
			await vi.advanceTimersByTimeAsync(ms);
			const killed = child.signals.length > 0;
			if (!killed) child.emit("close", 0);
			await run;
			said = err.text.join("");
			return killed;
		} finally {
			vi.useRealTimers();
			stdout.mockRestore();
		}
	}

	it("defaults where the variable is unset or empty", async () => {
		for (const value of [undefined, ""]) {
			vi.stubEnv(stallEnv, value);
			expect(await killedAfter(defaultMs - 1)).toBe(false);
			expect(await killedAfter(defaultMs)).toBe(true);
		}
	});

	it("takes a number that is given", async () => {
		vi.stubEnv(stallEnv, "1000");
		expect(await killedAfter(999)).toBe(false);
		expect(await killedAfter(1000)).toBe(true);
	});

	it("takes zero, which disables the watchdog", async () => {
		vi.stubEnv(stallEnv, "0");
		await killedAfter(defaultMs * 10);
		expect(said).not.toContain("SUITE STALLED");
		expect(said).toContain("SUITE CEILING");
	});

	it("ignores a value that is not a number, rather than disarming", async () => {
		for (const value of ["five minutes", "-1"]) {
			vi.stubEnv(stallEnv, value);
			expect(await killedAfter(defaultMs - 1)).toBe(false);
			expect(await killedAfter(defaultMs)).toBe(true);
		}
	});
});
