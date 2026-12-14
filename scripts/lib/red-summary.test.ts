// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
	collectRed,
	printRedSummary,
	type RedModule,
	saveRedSummary,
} from "./red-summary.mts";
import { parseFailingFiles } from "./suite-output.js";

const buildFailed = (fullName: string, error: object) => ({
	fullName,
	result: () => ({ state: "failed", errors: [error] }),
});
const passed = { fullName: "fine", result: () => ({ state: "passed" }) };

const buildModule = (
	moduleId: string,
	tests: ReturnType<typeof buildFailed>[],
	errors: unknown[] = [],
): RedModule => ({
	moduleId,
	errors: () => errors,
	children: { allTests: () => tests },
});

const rel = (id: string) => path.relative("/repo", id);

const handOff = () =>
	path.join(fs.mkdtempSync(path.join(os.tmpdir(), "red-")), "r.json");

function printed(
	modules: RedModule[],
	unhandled: unknown[] = [],
	file = handOff(),
) {
	saveRedSummary(file, collectRed(modules, unhandled, rel));
	const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
	try {
		printRedSummary(file, "/logs/r.log");
		return stdout.mock.calls
			.map((c) => String(c[0]))
			.join("")
			.split("\n")
			.filter(Boolean);
	} finally {
		stdout.mockRestore();
	}
}

const assertion = {
	name: "AssertionError",
	message: "expected 1 to be 2 // Object.is equality",
	diff: "\u001b[32m- Expected\u001b[39m\n\u001b[31m+ Received\u001b[39m\n\n\u001b[32m- 2\u001b[39m\n\u001b[31m+ 1\u001b[39m",
};

describe("a red run's summary", () => {
	it("names each failing test by file and full name, with its first error's first line and the first diff", () => {
		expect(
			printed([
				buildModule("/repo/scripts/a.test.ts", [
					buildFailed("outer > adds", assertion),
					passed as never,
					buildFailed("outer > throws", {
						name: "Error",
						message: "boom\n    at somewhere",
					}),
				]),
			]),
		).toEqual([
			"RED FAIL SUMMARY (#7975): 2 of 3 tests failed; full output: /logs/r.log",
			"RED FAIL scripts/a.test.ts > outer > adds — AssertionError: expected 1 to be 2 // Object.is equality",
			"RED FAIL | - Expected",
			"RED FAIL | + Received",
			"RED FAIL | - 2",
			"RED FAIL | + 1",
			"RED FAIL scripts/a.test.ts > outer > throws — Error: boom",
		]);
	});

	it("prints nothing for a run with no failure", () => {
		expect(
			printed([buildModule("/repo/a.test.ts", [passed as never])]),
		).toEqual([]);
	});

	it("counts a file that errored before its tests and an unhandled error as errors outside a test", () => {
		expect(
			printed(
				[
					buildModule(
						"/repo/b.test.ts",
						[],
						[{ name: "SyntaxError", message: "Unexpected token" }],
					),
				],
				[{ name: "Error", message: "leaked rejection" }],
			),
		).toEqual([
			"RED FAIL SUMMARY (#7975): 0 of 0 tests failed, 2 error(s) outside a test; full output: /logs/r.log",
			"RED FAIL b.test.ts (the file itself) — SyntaxError: Unexpected token",
			"RED FAIL unhandled error — Error: leaked rejection",
		]);
	});

	it("stays short enough for a tail: six entries, the first diff alone and ten lines of it", () => {
		const longDiff = {
			...assertion,
			diff: Array.from({ length: 14 }, (_, i) => `line ${i}`).join("\n"),
		};
		const tests = Array.from({ length: 9 }, (_, i) =>
			buildFailed(`t${i}`, longDiff),
		);
		const lines = printed([buildModule("/repo/c.test.ts", tests)]);
		expect(
			lines.filter((l) => l.startsWith("RED FAIL c.test.ts")),
		).toHaveLength(6);
		expect(lines.filter((l) => l.startsWith("RED FAIL | line"))).toHaveLength(
			10,
		);
		expect(lines).toContain("RED FAIL | … 4 more diff line(s)");
		expect(lines.at(-1)).toBe("RED FAIL … and 3 more");
		expect(lines.every((l) => l.startsWith("RED FAIL"))).toBe(true);
	});

	it("names no file to a reader of `FAIL <path>` lines, such as the lander's failing-file parse", () => {
		const lines = printed(
			[buildModule("/repo/e.test.ts", [buildFailed("x", assertion)])],
			[{ name: "Error", message: "leaked" }],
		);
		expect(lines.length).toBeGreaterThan(0);
		expect(parseFailingFiles(lines.join("\n"))).toEqual([]);
	});

	it("is read once: the printing removes the hand-off file", () => {
		const file = handOff();
		printed(
			[buildModule("/repo/d.test.ts", [buildFailed("x", assertion)])],
			[],
			file,
		);
		expect(fs.existsSync(file)).toBe(false);
	});
});
