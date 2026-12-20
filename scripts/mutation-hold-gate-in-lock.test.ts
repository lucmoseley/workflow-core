// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	changeLine2,
	commit,
	commitCount,
	commitPaths,
	countLogLines,
	declareTestCommand,
	expectLanded,
	git,
	IN_LOCK_LINE,
	MONEY,
	MOVED_SOURCE,
	mutationHoldFixture,
	PRE_LOCK_LINE,
	readLog,
	readRuns,
	report,
	SEED,
	stubDir,
	write,
	writeGateStamp,
} from "./lib/mutation-hold-testkit.ts";
import { shellQuote } from "./lib/sh-quote.mts";

mutationHoldFixture();

describe("mutation-hold-gate.js — before the index lock (#1910)", () => {
	it("re-runs the hold in the lock where the commit's changes moved while the pre-lock run went", () => {
		changeLine2();
		fs.writeFileSync(path.join(stubDir, "mid"), MOVED_SOURCE);
		report([{ line: 2, status: "Killed" }]);
		const r = commitPaths([MONEY]);
		expect(r.status, r.stderr).toBe(0);
		expect(r.stderr).toContain(
			"no pre-lock green for the mutation hold — it was green",
		);
		expect(r.stderr).toContain("the commit's own changes moved while it ran");
		expect(readRuns().map((x) => [x.lock, x.money])).toEqual([
			[false, SEED.replace("amount > 100", "amount >= 100")],
			[true, MOVED_SOURCE],
		]);
		expect(git("show", `HEAD:${MONEY}`)).toBe(MOVED_SOURCE.trim());
	});

	it("stands the in-lock hold down on a stamp matching the commit's changes", () => {
		changeLine2();
		git("add", MONEY);
		const r = commit([MONEY], {
			extra: { WFC_MUTATION_STAMP: writeGateStamp("mutation") },
		});
		expectLanded(r);
		expect(readRuns()).toEqual([]);
	});

	it("runs the hold in the lock on a stamp naming other changes, saying so, and in silence where none is named", () => {
		changeLine2();
		git("add", MONEY);
		const at = writeGateStamp("mutation");
		write(MONEY, MOVED_SOURCE);
		report([{ line: 2, status: "Killed" }]);
		const r = commit([MONEY], { extra: { WFC_MUTATION_STAMP: at } });
		expectLanded(r);
		expect(r.stderr).toContain(`${IN_LOCK_LINE}: changes that do not match.`);
		expect(readRuns()).toHaveLength(1);

		write(MONEY, SEED);
		const plain = commit([MONEY]);
		expect(plain.status).toBe(0);
		expect(plain.stderr).not.toContain(IN_LOCK_LINE);
		expect(readRuns()).toHaveLength(2);
	});

	it("never stands the hold down on the test gate's stamp, nor the test gate on the hold's", () => {
		declareTestCommand();
		changeLine2();
		git("add", MONEY);
		report([{ line: 2, status: "Killed" }]);
		const r = commit([MONEY], {
			extra: {
				WFC_MUTATION_STAMP: writeGateStamp("test"),
				WFC_TEST_STAMP: writeGateStamp("mutation"),
			},
		});
		expectLanded(r);
		expect(r.stderr).toContain(`${IN_LOCK_LINE}: changes that do not match.`);
		expect(r.stderr).toContain(
			"in the lock — no pre-lock green stands it down: changes that do not match.",
		);
		expect(readRuns()).toHaveLength(1);
		expect(countLogLines("test.log")).toBe(1);
	});

	it("leaves a pre-lock fault to the hook, which fails open in the lock and logs it once", () => {
		changeLine2();
		report([{ line: 2, status: "Pending" }]);
		const r = commitPaths([MONEY]);
		expect(r.status, r.stderr).toBe(0);
		expect(commitCount()).toBe(2);
		expect(r.stderr).toContain(
			"could not classify a mutant's status (lib/money.js:2:7 Pending) before the lock, so the commit's hook judges it in the lock.",
		);
		expect(r.stderr).toContain(
			"no pre-lock green for the mutation hold — it judged nothing before the lock",
		);
		expect(readRuns().map((x) => x.lock)).toEqual([false, true]);
		expect(
			readLog().split("a commit went unchecked for a surviving mutant"),
		).toHaveLength(2);
	});

	it("runs the declared test, then the hold, once each before the lock, and the hook stands both down", () => {
		declareTestCommand();
		changeLine2();
		report([{ line: 2, status: "Killed" }]);
		const r = commitPaths([MONEY]);
		expect(r.status, r.stderr).toBe(0);
		expect(countLogLines("test.log")).toBe(1);
		expect(readRuns().map((x) => x.lock)).toEqual([false]);
		expect(
			r.stderr.indexOf(`running 'sh ${shellQuote(`${stubDir}/test.sh`)}'`),
		).toBeLessThan(r.stderr.indexOf(PRE_LOCK_LINE));
		expect(r.stderr).not.toContain("in the lock —");
	});
});
