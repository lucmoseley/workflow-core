// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	commit,
	dir,
	expectRefused,
	LINT,
	SUITE,
	seed,
	weakensLineSandbox,
	workflow,
	write,
} from "./lib/weakens-line-testkit.ts";

// code-edges loads: ../docs/agents/rules/weakens-line.txt

weakensLineSandbox();

const TEST_FILE = "scripts/a.test.ts";
const testFile = (...lines: string[]) =>
	['import { it, expect } from "vitest";', ...lines, ""].join("\n");

describe("check-weakens-line (#2235)", () => {
	it.each([
		["it.skip", '\tit.skip("b", () => expect(1).toBe(1));'],
		["describe.skipIf", 'describe.skipIf(!process.env.CI)("b", () => {});'],
	])(
		"refuses a %s added to a test file HEAD holds until a Weakens: line names it",
		(_, line) => {
			write(TEST_FILE, testFile('it("a", () => expect(1).toBe(1));'));
			seed();
			write(TEST_FILE, testFile('it("a", () => expect(1).toBe(1));', line));
			expectRefused(commit("skip it"), "a.test.ts");
			expect(commit("skip it\n\nWeakens: a.test.ts — hangs, #1\n").status).toBe(
				0,
			);
		},
	);

	it("refuses a skip added to a .spec. test file HEAD holds, naming it (#2271)", () => {
		const spec = "src/a.spec.ts";
		write(spec, testFile('it("a", () => expect(1).toBe(1));'));
		seed();
		write(spec, testFile('it.skip("a", () => expect(1).toBe(1));'));
		expectRefused(commit("skip it"), "a.spec.ts");
	});

	it.each([
		["mark.skip", '@pytest.mark.skip(reason="x")\n'],
		["mark.xfail", "@pytest.mark.xfail\n"],
		["a module-wide pytestmark", 'pytestmark = pytest.mark.skip(reason="x")\n'],
	])(
		"refuses a pytest %s added to a Python test file HEAD holds until a Weakens: line names it",
		(_, line) => {
			write("scripts/test_a.py", "def test_a():\n    assert True\n");
			seed();
			write(
				"scripts/test_a.py",
				`import pytest\n\n${line}def test_a():\n    assert True\n`,
			);
			expectRefused(commit("skip it"), "test_a.py");
			expect(commit("skip it\n\nWeakens: test_a.py — hangs, #1\n").status).toBe(
				0,
			);
		},
	);

	it.each([
		[
			"a longer file name holding it",
			"a.test.ts",
			"Weakens: data.test.ts — #1",
		],
		[
			"a longer command holding it",
			"npm run test",
			"Weakens: npm run test:py — #1",
		],
	])("refuses where the Weakens: line names only %s", (_, name, line) => {
		if (name === "a.test.ts") {
			write(TEST_FILE, testFile('it("a", () => expect(1).toBe(1));'));
			seed();
			write(TEST_FILE, testFile('it.skip("a", () => expect(1).toBe(1));'));
		} else {
			write(".github/workflows/ci.yml", workflow(LINT, SUITE));
			seed();
			write(".github/workflows/ci.yml", workflow(LINT));
		}
		expectRefused(commit(`weaken\n\n${line}\n`), name);
	});

	it("refuses a skip added under a rename, naming the new file", () => {
		const cases = ["b", "c", "d", "e"].map(
			(n) => `it("${n}", () => expect(1).toBe(1));`,
		);
		write(TEST_FILE, testFile('it("a", () => expect(1).toBe(1));', ...cases));
		seed();
		fs.rmSync(path.join(dir, TEST_FILE));
		write(
			"scripts/b.test.ts",
			testFile('it.skip("a", () => expect(1).toBe(1));', ...cases),
		);
		expectRefused(commit("rename and skip"), "b.test.ts");
	});

	it("passes a new test file's own skipIf on a tool's presence", () => {
		write(
			TEST_FILE,
			testFile('describe.skipIf(!hasGh)("gh", () => { it("a", () => {}); });'),
		);
		expect(commit("add a test").status).toBe(0);
	});

	it("passes a skip quoted inside a test's own fixture string", () => {
		write(TEST_FILE, testFile('it("a", () => expect(1).toBe(1));'));
		seed();
		write(
			TEST_FILE,
			testFile('it("a", () => expect("it.skip(").toBe("it.skip("));'),
		);
		expect(commit("quote a skip").status).toBe(0);
	});
});
