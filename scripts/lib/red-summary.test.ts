// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	collectRed,
	handRedSummary,
	printRedSummary,
	type RedModule,
} from "./red-summary.mts";
import { parseFailingFiles } from "./suite-output.js";

type RedTest = RedModule["children"]["allTests"] extends () => Iterable<infer T>
	? T
	: never;

const buildFailed = (fullName: string, error: object): RedTest => ({
	fullName,
	result: () => ({ state: "failed", errors: [error] }),
});
const passed: RedTest = {
	fullName: "fine",
	result: () => ({ state: "passed" }),
};

const buildModule = (
	moduleId: string,
	tests: RedTest[],
	errors: unknown[] = [],
): RedModule => ({
	moduleId,
	errors: () => errors,
	children: { allTests: () => tests },
});

const rel = (id: string) => path.relative("/repo", id);

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		fs.rmSync(dir, { recursive: true, force: true });
});

function handOff() {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "red-"));
	dirs.push(dir);
	return path.join(dir, "r.json");
}

const sink = () => {
	const text: string[] = [];
	return { text, write: (s: string) => text.push(s) };
};

function printed(
	modules: RedModule[],
	unhandled: unknown[] = [],
	file = handOff(),
) {
	handRedSummary(file, () => collectRed(modules, unhandled, rel));
	const out = sink();
	printRedSummary(file, "/logs/r.log", { out, err: sink() });
	return out.text.join("").split("\n").filter(Boolean);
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
					passed,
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
		expect(printed([buildModule("/repo/a.test.ts", [passed])])).toEqual([]);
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

	it("fits a tail -20 with the TEST LOG line: six entries, the first diff alone and ten lines of it", () => {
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
		expect(lines.length).toBeLessThanOrEqual(19);
	});

	it("shows the first diff even where it sits past the entries kept", () => {
		const thrown = { name: "Error", message: "no diff" };
		const tests = [
			...Array.from({ length: 7 }, (_, i) => buildFailed(`t${i}`, thrown)),
			buildFailed("diffed", assertion),
		];
		const lines = printed([buildModule("/repo/f.test.ts", tests)]);
		expect(lines).toContain(
			"RED FAIL f.test.ts > diffed — AssertionError: expected 1 to be 2 // Object.is equality",
		);
		expect(lines).toContain("RED FAIL | - Expected");
	});

	it("names no file to a reader of `FAIL <path>` lines, such as the lander's failing-file parse", () => {
		const lines = printed(
			[buildModule("/repo/e.test.ts", [buildFailed("x", assertion)])],
			[{ name: "Error", message: "leaked" }],
		);
		expect(lines.length).toBeGreaterThan(0);
		expect(parseFailingFiles(lines.join("\n"))).toEqual([]);
	});

	it("says so, in a line no `FAIL <path>` reader takes, where the hand-off cannot be written", () => {
		const out = sink();
		handRedSummary(
			path.join(handOff(), "no-such-dir", "r.json"),
			() =>
				collectRed(
					[buildModule("/repo/g.test.ts", [buildFailed("x", assertion)])],
					[],
					rel,
				),
			out,
		);
		const said = out.text.join("");
		expect(said).toContain("RED FAIL SUMMARY UNWRITTEN (#7975)");
		expect(parseFailingFiles(said)).toEqual([]);
	});

	it("warns and prints nothing where the hand-off is torn, and removes it", () => {
		const file = handOff();
		fs.writeFileSync(file, '{"failed":1,"tests":');
		const out = sink();
		const err = sink();
		printRedSummary(file, null, { out, err });
		expect(out.text).toEqual([]);
		expect(err.text.join("")).toContain("would not read");
		expect(fs.existsSync(file)).toBe(false);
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
