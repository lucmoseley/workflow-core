// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	changeLine2,
	commit,
	expectHeld,
	expectLanded,
	expectRuleAppended,
	GATES_END,
	HOLD_BLOCK,
	MONEY,
	mutationHoldFixture,
	report,
	scratch,
	stubDir,
	TEST_GATE_OPEN,
	WIRING,
} from "./lib/mutation-hold-testkit.ts";
import { HOOK } from "./lib/precommit-gate-testkit.ts";

mutationHoldFixture();

describe("mutation-hold-gate.js — wiring", () => {
	it("runs from .husky/pre-commit below the early-gates marker, after the test gate", () => {
		const lines = HOOK.split("\n");
		const at = lines.indexOf(HOLD_BLOCK.split("\n")[0] ?? "");
		expect(HOLD_BLOCK.split("\n")).toContain(WIRING);
		expect(at).toBeGreaterThan(lines.indexOf(GATES_END ?? ""));
		expect(at).toBeGreaterThan(
			lines.findIndex((l) => l.startsWith(TEST_GATE_OPEN)),
		);
	});
});

describe("mutation-hold-gate.js — the verdict", () => {
	it("refuses a survivor on a changed line, naming the area, the mutant, the ways past and the rule", () => {
		changeLine2();
		report([{ line: 2, status: "Survived", col: 7, endCol: 20 }]);
		const r = commit([MONEY]);
		expectHeld(r);
		expect(r.stderr).toContain("Areas touched: money.");
		expect(r.stderr).toContain(
			"  lib/money.js:2:7  ConditionalExpression  amount >= 100 → true  Survived",
		);
		expect(r.stderr).toContain("a test that kills it");
		expect(r.stderr).toContain(
			"// Stryker disable next-line <mutator>: <reason>",
		);
		expectRuleAppended(r);
	});

	it("passes a survivor on an unchanged line, as a report carrying cached mutants has", () => {
		changeLine2();
		report([
			{ line: 2, status: "Killed" },
			{ line: 6, status: "Survived", col: 10, endCol: 16 },
		]);
		expectLanded(commit([MONEY]));
	});

	it("refuses NoCoverage like a survivor, and names only the in-range mutant", () => {
		changeLine2();
		report([
			{ line: 2, status: "NoCoverage" },
			{ line: 6, status: "NoCoverage", col: 10, endCol: 16 },
		]);
		const r = commit([MONEY]);
		expectHeld(r);
		expect(r.stderr).toContain("lib/money.js:2:7 ");
		expect(r.stderr).toContain("NoCoverage");
		expect(r.stderr).not.toContain("lib/money.js:6:");
	});

	it.each(["Killed", "Timeout", "Ignored", "CompileError", "RuntimeError"])(
		"passes %s on a changed line",
		(status) => {
			changeLine2();
			report([{ line: 2, status }]);
			expectLanded(commit([MONEY]));
		},
	);

	it("refuses a static NoCoverage mutant, which no false Survived explains", () => {
		changeLine2();
		report([
			{ line: 2, status: "NoCoverage", static: true, testsCompleted: 0 },
		]);
		expectHeld(commit([MONEY]));
	});

	it("leaves a static mutant no test ran unjudged, naming it", () => {
		changeLine2();
		report([{ line: 2, status: "Survived", static: true, testsCompleted: 0 }]);
		const r = commit([MONEY]);
		expectLanded(r);
		expect(r.stderr).toContain("static mutant(s) no test ran");
		expect(r.stderr).toContain("lib/money.js:2:7");
	});

	it("reads the replaced source from the staged file where the report carries none", () => {
		changeLine2();
		report([{ line: 2, status: "Survived" }], { source: false });
		const r = commit([MONEY]);
		expectHeld(r);
		expect(r.stderr).toContain("amount >= 100 → true");
	});

	it("refuses a red initial run as red tests, not as mutants", () => {
		changeLine2();
		report([{ line: 2, status: "Survived" }]);
		fs.writeFileSync(path.join(stubDir, "red"), "");
		const r = commit([MONEY]);
		expectHeld(r);
		expect(r.stderr).toContain("initial test run is RED");
		expect(r.stderr).not.toContain("lib/money.js:2:");
		expectRuleAppended(r);
	});

	it("refuses a Stryker that cannot run, rather than passing", () => {
		changeLine2();
		const r = commit([MONEY], {
			extra: { WFC_STRYKER: path.join(scratch, "no-such-stryker") },
		});
		expectHeld(r);
		expect(r.stderr).toContain("Stryker did not finish");
		expect(r.stderr).toContain("and commit again");
		expectRuleAppended(r);
	});
});
