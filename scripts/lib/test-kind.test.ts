// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { GATES } from "./precommit-gates.js";
import {
	buildInfixTestName,
	COLLECTED_TEST,
	isCheckerScript,
	isCollectedTestOrConftest,
	isJsTestFile,
	isProgramKind,
	isTestKind,
	isTestKindOrCollectedTest,
	JS_TEST_FILE,
	PY_COLLECTED_TEST,
	PY_TEST_FILE,
	PYTEST_DEFAULT_FILES,
	pytestSiblings,
	siblingTests,
	spellSiblingTests,
} from "./test-kind.mts";

describe("buildInfixTestName", () => {
	it.each([
		["lib.test.ts", "lib.accept.test.ts"],
		["lib.spec.ts", "lib.accept.spec.ts"],
		["lib.test.mts", "lib.accept.test.mts"],
		["a/b.spec.jsx", "a/b.accept.spec.jsx"],
	])("names %s's copy %s (#3387)", (rel, copy) => {
		expect(buildInfixTestName(rel, "accept")).toBe(copy);
	});

	it.each(["notes.md", "lib.ts"])(
		"names no copy of %s, no test file",
		(rel) => {
			expect(buildInfixTestName(rel, "accept")).toBeNull();
		},
	);
});

describe("isTestKind", () => {
	it.each([
		"scripts/a.test.ts",
		"app/b.test.tsx",
		"c.test.js",
		"c.test.mjs",
		"c.test.cjs",
		"c.test.jsx",
		"c.test.mts",
		"a.spec.ts",
		"app/b.spec.tsx",
		"c.spec.js",
		"c.spec.cjs",
		"c.spec.mjs",
		"c.spec.jsx",
		"c.spec.mts",
		"test/helper.js",
		"scripts/tests/helper.js",
		"scripts/lib/fixtures/probe.js",
		"testkits/x.js",
		"lib/stubs/gh.js",
		"lib/fakes/clock.ts",
		"scripts/lib/thing-testkit.ts",
		"scripts/lib/thing-testkit.mts",
		"scripts/lib/run.harness.js",
		"lib/fake-gh.js",
		"lib/stub.ts",
		"py/test_d.py",
		"py/e_test.py",
		"py/conftest.py",
	])("calls %s test kind", (rel) => {
		expect(isTestKind(rel)).toBe(true);
	});

	it.each([
		"scripts/check-code-standards.js",
		"scripts/lib/latest.js",
		"scripts/contest.js",
		"py/testing_utils.py",
		"lib/stubborn.js",
		"docs/test-read-edges.json",
		"docs/spec.md",
		"lib/inspect.ts",
	])("calls %s code", (rel) => {
		expect(isTestKind(rel)).toBe(false);
	});
});

describe("isProgramKind", () => {
	it.each([
		"scripts/check-code-standards.js",
		"scripts/lib/test-kind.mts",
		"scripts/lib/read.mjs",
		"scripts/a.cjs",
		"scripts/vitest-json-reporter.ts",
		"scripts/census/vitest.config.ts",
		".claude/skills/research/scripts/fetch.mts",
		".claude/skills/research/scripts/deep/walk.js",
	])("routes %s to base §0's program row", (rel) => {
		expect(isProgramKind(rel)).toBe(true);
	});

	it.each([
		"scripts/a.test.ts",
		"scripts/lib/fixtures/probe.js",
		"scripts/lib/thing-testkit.ts",
		"scripts/run.sh",
		"scripts/a.tsx",
		".claude/skills/research/hooks/register.ts",
		"lib/inspect.ts",
		"app/scripts/x.js",
	])("routes %s elsewhere", (rel) => {
		expect(isProgramKind(rel)).toBe(false);
	});
});

describe("isCheckerScript", () => {
	it.each([
		["scripts/check-a.js", true],
		["scripts/check-a.mts", true],
		["scripts/check-a.ts", true],
		["scripts/check-a.test.ts", false],
		["scripts/lib/check-a.js", false],
		["scripts/check-a.sh", false],
		["scripts/check-a.jsx", false],
	])("calls %s a checker: %s", (rel, want) => {
		expect(isCheckerScript(rel)).toBe(want);
	});
});

describe("COLLECTED_TEST", () => {
	it.each([
		"a.test.js",
		"app/A.test.jsx",
		"lib/a.test.mts",
		"lib/a.test.cts",
		"src/a.test.tsx",
		"py/test_d.py",
		"py/e_test.py",
		"test/a.test.py",
		"a.spec.ts",
		"app/A.spec.jsx",
	])("calls %s a collected test", (rel) => {
		expect(COLLECTED_TEST.test(rel)).toBe(true);
	});

	it.each([
		"tests/helper.ts",
		"scripts/lib/thing-testkit.ts",
		"py/conftest.py",
		"a.test.md",
		"docs/spec.md",
	])("calls %s no collected test", (rel) => {
		expect(COLLECTED_TEST.test(rel)).toBe(false);
	});
});

describe("isCollectedTestOrConftest", () => {
	it.each([
		"scripts/guard-x.test.ts",
		"scripts/foo.test.tsx",
		"scripts/foo.spec.ts",
		"scripts/test_evidence_corpus.py",
		"scripts/evidence_corpus_test.py",
		"scripts/foo.test.py",
		"scripts/conftest.py",
		"conftest.py",
		"foo.spec.js",
	])("calls %s a collected test or conftest.py", (rel) => {
		expect(isCollectedTestOrConftest(rel)).toBe(true);
	});

	it.each([
		"scripts/guard-x.sh",
		"scripts/check-landing-stall.js",
		"scripts/evidence_test_support.py",
		"scripts/lib/git-fixture.ts",
		"scripts/lib-closure-fixture.ts",
		"scripts/my_conftest.py",
		".husky/pre-commit",
	])("calls %s neither", (rel) => {
		expect(isCollectedTestOrConftest(rel)).toBe(false);
	});
});

describe("isTestKindOrCollectedTest", () => {
	it.each([
		"scripts/foo.test.py",
		"scripts/foo.test.ts",
		"scripts/test_foo.py",
		"scripts/conftest.py",
		"scripts/lib/git-fixture.ts",
		"scripts/tests/helper.js",
	])("calls %s a test kind or collected test", (rel) => {
		expect(isTestKindOrCollectedTest(rel)).toBe(true);
	});

	it.each([
		"scripts/check-landing-stall.js",
		"scripts/evidence_test_support.py",
		"scripts/my_conftest.py",
		".husky/pre-commit",
	])("calls %s neither", (rel) => {
		expect(isTestKindOrCollectedTest(rel)).toBe(false);
	});
});

describe("siblingTests", () => {
	const tests = siblingTests("scripts/guard-c");

	it("names each form once, every one a test the suite collects", () => {
		expect(new Set(tests).size).toBe(tests.length);
		for (const t of tests)
			expect(JS_TEST_FILE.test(t) || PY_COLLECTED_TEST.test(t), t).toBe(true);
	});

	it("spells out every suffix JS_TEST_FILE takes, so a form added there reaches it", () => {
		const letters = ["", "c", "m", "j", "t", "x", "p", "s"];
		const exts = letters.flatMap((a) =>
			letters.flatMap((b) => letters.map((c) => `${a}${b}${c}s`)),
		);
		const candidates = ["test", "spec", "tests", "e2e"].flatMap((kind) =>
			[...exts, ...exts.map((e) => `${e}x`)].map(
				(ext) => `scripts/guard-c.${kind}.${ext}`,
			),
		);
		expect(tests.filter((t) => JS_TEST_FILE.test(t)).sort()).toEqual(
			[...new Set(candidates.filter((t) => JS_TEST_FILE.test(t)))].sort(),
		);
	});

	it.each([
		"scripts/guard-c.test.ts",
		"scripts/guard-c.test.js",
		"scripts/guard-c.test.mts",
		"scripts/guard-c.spec.js",
		"scripts/guard-c.spec.cjs",
		"scripts/test_guard-c.py",
		"scripts/guard-c_test.py",
		"scripts/guard-c.test.py",
	])("takes %s", (rel) => {
		expect(tests).toContain(rel);
	});

	it.each([
		"scripts/guard-c.sh",
		"scripts/guard-c.js",
		"scripts/guard-cx.test.ts",
		"scripts/lib/guard-c.test.ts",
		"scripts/guard-c.spec.py",
	])("leaves out %s", (rel) => {
		expect(tests).not.toContain(rel);
	});

	it("spells the forms for a refusal, the Python ones in the stem's directory", () => {
		expect(spellSiblingTests("scripts/guard-c")).toBe(
			"scripts/guard-c.{test,spec}.{,c,m}{j,t}s{,x}, scripts/test_guard-c.py, scripts/guard-c_test.py or scripts/guard-c.test.py",
		);
	});

	it("gives pytest's half by its default python_files", () => {
		expect(pytestSiblings("corpus")).toEqual([
			"test_corpus.py",
			"corpus_test.py",
		]);
	});
});

describe("the test readings outside test-kind.mts", () => {
	it("gives Sonar both test keys as globs of what JS_TEST_FILE and PY_TEST_FILE take (#3810)", () => {
		const properties = fs.readFileSync(
			path.resolve(__dirname, "..", "..", ".sonarcloud.properties"),
			"utf8",
		);
		const globs = (key: string) =>
			properties
				.split("\n")
				.find((line) => line.startsWith(`${key}=`))
				?.slice(key.length + 1)
				.split(",");
		const expected = siblingTests("**/*").filter(
			(glob) => isJsTestFile(glob) || PY_TEST_FILE.test(glob),
		);
		expect(globs("sonar.exclusions")).toEqual(expected);
		expect(globs("sonar.test.inclusions")).toEqual(expected);
	});

	it("leaves python_files unset in pytest.ini, so pytest collects PY_TEST_FILE's both names (#3810)", () => {
		const ini = fs.readFileSync(
			path.resolve(__dirname, "..", "..", "pytest.ini"),
			"utf8",
		);
		expect(ini).toContain("[pytest]");
		expect(ini).not.toMatch(/^\s*python_files\b/m);
	});
});

describe("PY_TEST_FILE against pytest's default names", () => {
	it.each([
		["test_a.py", true],
		["a_test.py", true],
		["scripts/test_a.py", true],
		["scripts/a_test.py", true],
		["tests_a.py", false],
		["a_tests.py", false],
		["testa.py", false],
		["atest.py", false],
		["a.test.py", false],
		["test_a.pyc", false],
	])("reads %s as pytest's default names do: %s (#3849)", (name, collected) => {
		expect(PY_TEST_FILE.test(name)).toBe(collected);
		expect(
			PYTEST_DEFAULT_FILES.some((glob) =>
				path.matchesGlob(path.basename(name), glob),
			),
		).toBe(collected);
	});
});

describe("JS_TEST_FILE against vitest.config.ts", () => {
	it("takes what the config's include collects, path for path", () => {
		const config = fs.readFileSync(
			path.resolve(__dirname, "..", "..", "vitest.config.ts"),
			"utf8",
		);
		const block = /\binclude: \[\n([\s\S]*?)\n\t*\],/.exec(config)?.[1] ?? "";
		const globs = [...block.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
		expect(globs.length).toBeGreaterThan(0);
		const letters = ["", "c", "m", "j", "t", "x", "s"];
		const exts = letters.flatMap((a) =>
			letters.flatMap((b) => letters.map((c) => `${a}${b}${c}s`)),
		);
		const paths = ["test", "spec", "tests", "e2e"].flatMap((kind) =>
			[...exts, ...exts.map((e) => `${e}x`)].flatMap((ext) => [
				`a.${kind}.${ext}`,
				`scripts/lib/a.${kind}.${ext}`,
				`.claude/skills/s/a.${kind}.${ext}`,
			]),
		);
		for (const p of paths)
			expect(
				globs.some((g) => path.matchesGlob(p, g)),
				p,
			).toBe(JS_TEST_FILE.test(p));
	});
});

describe("JS_TEST_FILE in the pre-commit rows", () => {
	it.each([
		["check-guard-test-isolation", "scripts"],
		["check-host-root-test-isolation", "scripts"],
		["check-git-fixture-identity", "scripts"],
		["check-test-env-writes", "scripts"],
		["check-test-spawn", ".claude/skills/x"],
	])(
		"arms the %s row on every test file vitest collects under %s",
		(checker, root) => {
			const row = GATES.find((g) => g.script === `scripts/${checker}.js`);
			expect(row).toBeDefined();
			for (const p of siblingTests(`${root}/a`).filter(isJsTestFile))
				expect(row && "pattern" in row.arm && row.arm.pattern.test(p), p).toBe(
					true,
				);
		},
	);
});
