// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
	NO_TIMEOUT,
	spawnChild,
	spawnOrThrow,
	spawnRaw,
} from "./child-spawn.js";

const node = (script: string, timeout: number) =>
	spawnChild(process.execPath, ["-e", script], { timeout });

// guess, #5529
const AMPLE_MS = 30_000;

describe("spawnChild (#3814)", () => {
	it("returns a clean child's output, with no failure", () => {
		expect(node(`process.stdout.write("done\\n")`, AMPLE_MS)).toMatchObject({
			status: 0,
			stdout: "done\n",
			stderr: "",
			failed: null,
			out: "done",
		});
	});

	it("names a failed child's exit, and keeps what it printed", () => {
		expect(
			node(`console.error("why"); process.exit(3)`, AMPLE_MS),
		).toMatchObject({ status: 3, failed: "exit 3", out: "why" });
	});

	it("names the timeout that ended a child", () => {
		// guess, #5529
		const r = node("setTimeout(() => {}, 60_000)", 300);
		expect(r.status).toBeNull();
		expect(r.failed).toContain("ETIMEDOUT");
	});
});

describe("spawnRaw (#7384)", () => {
	it("names the signal that ended a child, and runs one past the old 1 MiB buffer under no timeout", () => {
		expect(
			spawnRaw("sh", ["-c", "kill -TERM $$"], { timeout: AMPLE_MS }),
		).toMatchObject({ status: null, signal: "SIGTERM" });
		const big = spawnRaw(
			process.execPath,
			["-e", `process.stdout.write("x".repeat(2 * 1024 * 1024))`],
			{ timeout: NO_TIMEOUT },
		);
		expect(big.error).toBeUndefined();
		expect(big.stdout).toHaveLength(2 * 1024 * 1024);
	});

	it("keeps the error of a child that never ran, fed the same input", () => {
		const r = spawnRaw("no-such-program-7384", [], {
			input: "x".repeat(1_000_000),
			timeout: AMPLE_MS,
		});
		expect(r.status).toBeNull();
		expect(r.error).toMatchObject({ code: "ENOENT" });
	});

	it("keeps the verdict of a child that exits without reading its input, where one that never ran keeps its error", () => {
		expect(
			spawnRaw("sh", ["-c", "echo verdict"], {
				input: "x".repeat(1_000_000),
				timeout: AMPLE_MS,
			}),
		).toEqual({
			status: 0,
			signal: null,
			pid: expect.any(Number),
			output: [null, "verdict\n", ""],
			stdout: "verdict\n",
			stderr: "",
			error: undefined,
		});
	});
});

describe("spawnOrThrow (#7396)", () => {
	it("returns a clean child's stdout", () => {
		expect(spawnOrThrow("sh", ["-c", "echo out"], { timeout: AMPLE_MS })).toBe(
			"out\n",
		);
	});

	it("throws Command failed on a non-zero exit, carrying its status and stderr", () => {
		expect(() =>
			spawnOrThrow("sh", ["-c", "echo why >&2; exit 4"], {
				timeout: AMPLE_MS,
			}),
		).toThrow(
			expect.objectContaining({
				message: "Command failed: sh -c echo why >&2; exit 4\nwhy\n",
				status: 4,
				stderr: "why\n",
			}),
		);
	});

	it("throws the spawn error of a child that never ran", () => {
		expect(() =>
			spawnOrThrow("no-such-program-7396", [], { timeout: AMPLE_MS }),
		).toThrow(expect.objectContaining({ code: "ENOENT", status: null }));
	});

	it("throws ETIMEDOUT for a child past its timeout", () => {
		// guess, #5529
		expect(() =>
			spawnOrThrow(process.execPath, ["-e", "setTimeout(() => {}, 60_000)"], {
				timeout: 300,
			}),
		).toThrow(expect.objectContaining({ code: "ETIMEDOUT" }));
	});

	it('rethrows what spawnSync threw before any child launched, unwrapped and with no status, where "throws the spawn error of a child that never ran" keeps the error spawnSync returned (#7609)', () => {
		let thrown: unknown;
		try {
			spawnOrThrow("sh", ["a\0b"], { timeout: AMPLE_MS });
		} catch (e) {
			thrown = e;
		}
		expect(thrown).toBeInstanceOf(TypeError);
		expect(thrown).toMatchObject({ code: "ERR_INVALID_ARG_VALUE" });
		expect(thrown).not.toHaveProperty("status");
	});
});
