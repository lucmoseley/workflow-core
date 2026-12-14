// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	collectRed,
	formatRedSummary,
	type RedModule,
	saveRedSummary,
	takeRedSummary,
} from "./red-summary.mts";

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

const assertion = {
	name: "AssertionError",
	message: "expected 1 to be 2 // Object.is equality",
	diff: "\u001b[32m- Expected\u001b[39m\n\u001b[31m+ Received\u001b[39m\n\n\u001b[32m- 2\u001b[39m\n\u001b[31m+ 1\u001b[39m",
};

describe("a red run's summary", () => {
	it("names each failing test by file and full name, with its first error's first line", () => {
		const run = collectRed(
			[
				buildModule("/repo/scripts/a.test.ts", [
					buildFailed("outer > adds", assertion),
					passed as never,
					buildFailed("outer > throws", {
						name: "Error",
						message: "boom\n    at somewhere",
					}),
				]),
			],
			[],
			rel,
		);
		expect(run && formatRedSummary(run, "/logs/r.log")).toEqual([
			"FAIL SUMMARY (#7975): 2 of 3 tests failed; full output: /logs/r.log",
			"FAIL scripts/a.test.ts > outer > adds — AssertionError: expected 1 to be 2 // Object.is equality",
			"FAIL   | - Expected",
			"FAIL   | + Received",
			"FAIL   | - 2",
			"FAIL   | + 1",
			"FAIL scripts/a.test.ts > outer > throws — Error: boom",
		]);
	});

	it("is null for a run with no failure, so a green run prints none", () => {
		expect(
			collectRed([buildModule("/repo/a.test.ts", [passed as never])], [], rel),
		).toBeNull();
	});

	it("counts a file that errored before its tests and an unhandled error as errors outside a test", () => {
		const run = collectRed(
			[
				buildModule(
					"/repo/b.test.ts",
					[],
					[{ name: "SyntaxError", message: "Unexpected token" }],
				),
			],
			[{ name: "Error", message: "leaked rejection" }],
			rel,
		);
		expect(run && formatRedSummary(run, "/logs/r.log")).toEqual([
			"FAIL SUMMARY (#7975): 0 of 0 tests failed, 2 error(s) outside a test; full output: /logs/r.log",
			"FAIL b.test.ts (the file itself) — SyntaxError: Unexpected token",
			"FAIL unhandled error — Error: leaked rejection",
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
		const run = collectRed([buildModule("/repo/c.test.ts", tests)], [], rel);
		const lines = run ? formatRedSummary(run, "/logs/r.log") : [];
		expect(lines.filter((l) => l.startsWith("FAIL c.test.ts"))).toHaveLength(6);
		expect(lines.filter((l) => l.startsWith("FAIL   | line"))).toHaveLength(10);
		expect(lines).toContain("FAIL   | … 4 more diff line(s)");
		expect(lines.at(-1)).toBe("FAIL … and 3 more");
		expect(lines.every((l) => l.startsWith("FAIL"))).toBe(true);
	});

	it("crosses the process boundary through its file, which the reading removes", () => {
		const file = path.join(
			fs.mkdtempSync(path.join(os.tmpdir(), "red-")),
			"r.json",
		);
		const run = collectRed(
			[buildModule("/repo/d.test.ts", [buildFailed("x", assertion)])],
			[],
			rel,
		);
		saveRedSummary(file, run);
		expect(takeRedSummary(file)).toEqual(run);
		expect(fs.existsSync(file)).toBe(false);
		expect(takeRedSummary(file)).toBeNull();
	});
});
