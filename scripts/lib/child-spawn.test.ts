// @vitest-environment node
import { describe, expect, it } from "vitest";
import { spawnChild, spawnRaw } from "./child-spawn.js";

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
			stdout: "verdict\n",
			stderr: "",
			error: undefined,
		});
	});
});
