// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	CONFIG,
	changeLine2,
	commitCount,
	commitPaths,
	countLogLines,
	git,
	IN_LOCK_LINE,
	MONEY,
	mutationHoldFixture,
	PRE_LOCK_LINE,
	readRuns,
	report,
	stubDir,
	write,
} from "./lib/mutation-hold-testkit.ts";

mutationHoldFixture();

describe("mutation-hold-gate.js — before the index lock (#1910)", () => {
	it("runs the hold once through commit-paths, before the lock, and the hook stands down on its green", () => {
		changeLine2();
		report([{ line: 2, status: "Killed" }]);
		const r = commitPaths([MONEY]);
		expect(r.status, r.stderr).toBe(0);
		expect(commitCount()).toBe(2);
		expect(readRuns().map((x) => x.lock)).toEqual([false]);
		expect(r.stderr).toContain("commit-paths: the mutation hold is green");
		expect(r.stderr).not.toContain(IN_LOCK_LINE);
	});

	it("names a path it cannot mutate once through commit-paths, the hook standing down", () => {
		changeLine2();
		write("lib/rates.json", '{"a":1}\n');
		report([{ line: 2, status: "Killed" }]);
		const r = commitPaths([MONEY, "lib/rates.json"]);
		expect(r.status, r.stderr).toBe(0);
		expect(r.stderr.split("skipped: lib/rates.json.")).toHaveLength(2);
	});

	it("refuses a survivor before the lock with exit 3, nothing written", () => {
		changeLine2();
		report([{ line: 2, status: "Survived" }]);
		const r = commitPaths([MONEY]);
		expect(r.status).toBe(3);
		expect(commitCount()).toBe(1);
		expect(readRuns().map((x) => x.lock)).toEqual([false]);
		expect(r.stderr).toContain(
			"  lib/money.js:2:7  ConditionalExpression  amount >= 100 → true  Survived",
		);
		expect(r.stderr).toContain(
			"the mutation hold refused this commit before it took the index lock",
		);
		expect(git("diff", "--cached", "--name-only")).toBe("");
	});

	it("holds in the lock a commit whose working-copy config drops HEAD's glob, running nothing before it (#4331)", () => {
		write(
			CONFIG,
			JSON.stringify({ modules: ["mutation"], sensitivePaths: [] }),
		);
		changeLine2();
		report([{ line: 2, status: "Survived" }]);
		const r = commitPaths([MONEY], { WFC_MODULES: undefined });
		expect(r.status).toBe(3);
		expect(r.stderr).toContain(
			"  lib/money.js:2:7  ConditionalExpression  amount >= 100 → true  Survived",
		);
		expect(r.stderr).toContain("rule:mutation-hold");
		expect(r.stderr).not.toContain(PRE_LOCK_LINE);
		expect(readRuns().map((x) => x.lock)).toEqual([true]);
		expect(commitCount()).toBe(1);
	});

	it("reports a lint finding before any mutation run starts", () => {
		changeLine2();
		fs.writeFileSync(path.join(stubDir, "lint-red"), "");
		const r = commitPaths([MONEY]);
		expect(r.status).toBe(3);
		expect(r.stderr).toContain("lint: a finding in lib/money.js");
		expect(r.stderr).toContain("so the mutation hold never started");
		expect(readRuns()).toEqual([]);
		expect(commitCount()).toBe(1);
	});

	it("runs no early gate on a commit the hold does not judge, the hook running its gates once", () => {
		write("app/page.js", "new\n");
		const r = commitPaths(["app/page.js"]);
		expect(r.status, r.stderr).toBe(0);
		expect(countLogLines("lint.log")).toBe(1);
		expect(readRuns()).toEqual([]);
	});

	it("starts nothing before the lock with the module off, the hook running its gates once", () => {
		changeLine2();
		const r = commitPaths([MONEY], { WFC_MODULES: "" });
		expect(r.status, r.stderr).toBe(0);
		expect(readRuns()).toEqual([]);
		expect(countLogLines("lint.log")).toBe(1);
	});
});
