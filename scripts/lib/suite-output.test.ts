// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import {
	noVerdictWhy,
	parseFailingFiles,
	parseFailingRun,
	parseFailingTests,
	runPastLoadHold,
	SUITE_NOT_RUN_EXIT,
} from "./suite-output.js";

it("names the failing tests vitest and pytest print, each with its error's first line (#3937)", () => {
	expect(
		parseFailingTests(
			[
				" \u001b[31mFAIL\u001b[39m  scripts/a.test.ts > suite > it",
				" FAIL  scripts/a.test.ts > suite > other",
				"",
				"AssertionError: expected 1 to be 2",
				" FAIL  scripts/b.test.ts [ scripts/b.test.ts ]",
				"Error: Failed to load",
				" FAIL  scripts/c.test.ts > suite > it",
				"FAILED scripts/test_d.py::test_x - AssertionError: no",
				"FAILED scripts/test_d.py::test_y",
				"ERROR scripts/test_e.py - ImportError",
			].join("\n"),
		),
	).toEqual([
		{
			file: "scripts/a.test.ts",
			test: "suite > it",
			message: "AssertionError: expected 1 to be 2",
			signature: expect.any(String),
		},
		{
			file: "scripts/a.test.ts",
			test: "suite > other",
			message: "AssertionError: expected 1 to be 2",
			signature: expect.any(String),
		},
		{
			file: "scripts/b.test.ts",
			test: "[ scripts/b.test.ts ]",
			message: "Error: Failed to load",
			signature: expect.any(String),
		},
		{ file: "scripts/c.test.ts", test: "suite > it" },
		{
			file: "scripts/test_d.py",
			test: "test_x",
			message: "AssertionError: no",
			signature: expect.any(String),
		},
		{ file: "scripts/test_d.py", test: "test_y" },
	]);
});

describe("a failure's signature (#3937)", () => {
	const scanRed = (offender: string) =>
		parseFailingTests(
			[
				" FAIL  scripts/lib/script-path-scan.test.ts > messages > name no script",
				"AssertionError: expected [ Array(1) ] to deeply equal []",
				"",
				"- Expected",
				"+ Received",
				"",
				"- []",
				"+ [",
				`+   "${offender}",`,
				"+ ]",
				"",
				" ❯ scripts/lib/script-path-scan.test.ts:78:4",
				"    76|   expect(",
			].join("\n"),
		)[0];
	const signed = (message: string) =>
		parseFailingTests(`FAILED scripts/test_a.py::test_x - ${message}`)[0]
			?.signature;

	it("tells the ticket's two offenders in one test apart, and shows the one found", () => {
		const first = scanRed("lib/review-findings.js:75");
		expect(first?.message).toBe(
			'AssertionError: expected [ Array(1) ] to deeply equal [] / - [] / + [ / +   "lib/review-findings.js:75", / + ]',
		);
		expect(first?.signature).not.toBe(
			scanRed("lib/pull-form.js:205")?.signature,
		);
	});

	it.each([
		["a moved line", "at lib/a.js:75", "at lib/a.js:79"],
		["a sha", "red at 4fbccfa99", "red at 8caad354d"],
		["a checkout's path", "/home/runner/w/lib/a.js", "/home/lucmo/lib/a.js"],
		[
			"a temp dir's path (#5727)",
			"in /tmp/ledger-SfFJ91",
			"in /tmp/ledger-PU2kUQ",
		],
		[
			"a Python temp dir (#5727)",
			"/tmp/tmpk3_x9qa1 gone",
			"/tmp/tmpz0abc_de gone",
		],
		[
			"a prefixed Python one (#5727)",
			"named-rerun-ab12cd_e",
			"named-rerun-zz9y_xwv",
		],
	])("is one across a difference only in %s", (_, was, now) => {
		expect(signed(was)).toBe(signed(now));
	});

	it("is one across paths whose lengths would cut a long message differently", () => {
		const tail = "x ".repeat(400);
		expect(signed(`/home/runner/work/lib/a.js ${tail}1`)).toBe(
			signed(`/h/lib/a.js ${tail}1`),
		);
		expect(signed(`/h/lib/a.js ${tail}one`)).not.toBe(
			signed(`/h/lib/a.js ${tail}two`),
		);
	});

	it("takes no runner progress line as a test's error", () => {
		expect(
			parseFailingTests(
				" FAIL  scripts/a.test.ts > it\n ✓ scripts/c.test.ts (3 tests)",
			),
		).toEqual([{ file: "scripts/a.test.ts", test: "it" }]);
	});

	describe("across two runs of one test in different temp dirs (#5727)", () => {
		const ledgerRed = (repo: string, got: string) =>
			parseFailingTests(
				[
					" FAIL  scripts/lib/run-ledger.test.ts > the ledger beside the marker stores (#2824) > writes one line",
					"AssertionError: expected [ { …(3) } ] to deeply equal [ { …(3) } ]",
					"",
					"- Expected",
					"+ Received",
					"",
					"    {",
					`+     "repo": "${repo}",`,
					`-     "lines": ${got},`,
					"    }",
				].join("\n"),
			)[0]?.signature;

		it("is one where only the mkdtemp basename differs", () => {
			expect(ledgerRed("ledger-SfFJ91", "2")).toBe(
				ledgerRed("ledger-PU2kUQ", "2"),
			);
		});

		it("is one where only the temp dir in a path differs", () => {
			const at = (dir: string) =>
				parseFailingTests(
					[
						" FAIL  scripts/a.test.ts > reads the ledger",
						`Error: ENOENT: no such file or directory, open '/tmp/${dir}/ledger.jsonl'`,
					].join("\n"),
				)[0]?.signature;
			expect(at("ledger-SfFJ91")).toBe(at("ledger-PU2kUQ"));
		});

		it("still tells apart words after a dash that no temp dir drew", () => {
			expect(ledgerRed("run-ledger", "2")).not.toBe(
				ledgerRed("run-update", "2"),
			);
		});

		it("still tells apart an assertion whose value differs", () => {
			expect(ledgerRed("ledger-SfFJ91", "2")).not.toBe(
				ledgerRed("ledger-PU2kUQ", "null"),
			);
		});
	});
});

describe("the entry's load hold (#5983)", () => {
	it("exits SUITE_NOT_RUN_EXIT, starting nothing, where the entry's load hold refuses (#5983)", async () => {
		const start = vi.fn(() => Promise.resolve(0));
		expect(await runPastLoadHold(() => Promise.resolve(false), start)).toBe(
			SUITE_NOT_RUN_EXIT,
		);
		expect(start).not.toHaveBeenCalled();
		expect(await runPastLoadHold(() => Promise.resolve(true), start)).toBe(0);
	});
});

describe("an ending with no verdict (#7383)", () => {
	it("reads 128+n for a signal n as no verdict", () => {
		expect(noVerdictWhy(137)).toBe("ended on signal 9 (exit 137)");
	});

	it("reads an exit whose n names no signal, such as 255, as an ordinary red", () => {
		expect(noVerdictWhy(255)).toBeNull();
	});
});

describe("a pytest failing subtest (#7904)", () => {
	const subLine =
		"SUBFAILED(file=\"'a b).html'\") tests/test_tokens.py::Tokens::test_dark - AssertionError: lit";
	const run = (summary: string) =>
		[
			"=========================== short test summary info ============================",
			subLine,
			"FAILED tests/test_log.py::Dated::test_bm_line - AssertionError: gone",
			summary,
		].join("\n");

	it("is named beside a FAILED test, file and test both", () => {
		const out = run(
			"2 failed, 1651 passed, 944 subtests passed in 291.70s (0:04:51)",
		);
		expect(parseFailingFiles(out)).toEqual([
			"tests/test_tokens.py",
			"tests/test_log.py",
		]);
		expect(parseFailingTests(out)).toContainEqual({
			file: "tests/test_tokens.py",
			test: "Tokens::test_dark",
			message: "AssertionError: lit",
			signature: expect.any(String),
		});
		expect(parseFailingRun(out).why).toBeNull();
	});
});

describe("a red whose named failures fall short of its runner's count (#7904)", () => {
	it("names no file where pytest counts more failures and errors than it names", () => {
		const out = [
			"FAILED tests/test_log.py::Dated::test_bm_line",
			"ERROR tests/test_db.py - ImportError",
			"========== 2 failed, 1 error, 40 passed, 3 subtests passed in 1.20s ==========",
		].join("\n");
		expect(parseFailingFiles(out)).toEqual([]);
		expect(parseFailingRun(out).why).toBe("reporting 3 failures but naming 2");
	});

	it("counts no captured ERROR log line as a named failure", () => {
		const out = [
			"ERROR    root:test_log.py:5 boom",
			"=========================== short test summary info ============================",
			"FAILED tests/test_log.py::Dated::test_bm_line",
			"========== 2 failed, 40 passed in 1.20s ==========",
		].join("\n");
		expect(parseFailingRun(out)).toEqual({
			files: [],
			why: "reporting 2 failures but naming 1",
		});
	});

	it("counts each failing subtest pytest tallies apart, against its own line", () => {
		const out = [
			"=========================== short test summary info ============================",
			"SUBFAILED[case] (i=1) tests/test_native.py::test_native - assert 1 == 0",
			"FAILED tests/test_native.py::test_native - contains 1 failed subtests",
			"1 failed, 1 subtests failed, 3 passed in 0.03s",
		].join("\n");
		expect(parseFailingRun(out)).toEqual({
			files: ["tests/test_native.py"],
			why: null,
		});
		expect(parseFailingRun(out.replace("1 subtests", "2 subtests")).why).toBe(
			"reporting 3 failures but naming 2",
		);
	});

	it("names no file from a captured log line outside pytest's summary", () => {
		const out = [
			"ERROR    root:test_log.py:5 boom",
			"=========================== short test summary info ============================",
			"FAILED tests/test_log.py::Dated::test_bm_line",
			"========== 1 failed, 40 passed in 1.20s ==========",
		].join("\n");
		expect(parseFailingRun(out)).toEqual({
			files: ["tests/test_log.py"],
			why: null,
		});
	});

	it("reads a vitest run and its retry each against its own count", () => {
		const out = [
			" FAIL  scripts/a.test.ts > it",
			" Test Files  1 failed | 1 passed (2)",
			" FAIL  scripts/a.test.ts > it",
			" Test Files  1 failed (1)",
		].join("\n");
		expect(parseFailingRun(out)).toEqual({
			files: ["scripts/a.test.ts"],
			why: null,
		});
	});

	it("reads no subtest path from inside its params", () => {
		expect(
			parseFailingFiles(
				"SUBFAILED(msg='a b::c') tests/test_x.py::test_t - AssertionError",
			),
		).toEqual(["tests/test_x.py"]);
	});

	it("sums the counts of several pytest runs in one output", () => {
		const out = [
			"FAILED tests/test_a.py::test_x",
			"1 failed, 3 passed in 0.10s",
			"FAILED tests/test_b.py::test_y",
			"1 failed, 3 passed in 0.10s",
		].join("\n");
		expect(parseFailingFiles(out)).toEqual([
			"tests/test_a.py",
			"tests/test_b.py",
		]);
	});

	it("names no file where vitest counts more failed files than it names", () => {
		const out = [
			" FAIL  scripts/a.test.ts > suite > it",
			" FAIL  scripts/a.test.ts > suite > other",
			" Test Files  2 failed | 10 passed (12)",
			"      Tests  3 failed | 40 passed (43)",
		].join("\n");
		expect(parseFailingFiles(out)).toEqual([]);
		expect(parseFailingRun(out).why).toBe(
			"reporting 2 failed files but naming 1",
		);
	});

	it("keeps the names where no count is printed", () => {
		expect(parseFailingFiles("FAILED tests/test_a.py::test_x")).toEqual([
			"tests/test_a.py",
		]);
	});
});
