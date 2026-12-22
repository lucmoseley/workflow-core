// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import {
	checkoutPerCase,
	commitIn,
	git,
	installHooks,
	isolatedLeft,
	landOnOrigin,
	main,
	queueTip,
	run,
	tmp,
	worktree,
} from "./lib/session-checkout-testkit.ts";
import { shellQuote } from "./lib/sh-quote.mts";

checkoutPerCase();

it("skips the range run where HEAD already sits on its pushed queue ref (#8106)", () => {
	const ran = path.join(tmp, "range-ran");
	expect(run(main, "cut", "one").status).toBe(0);
	const dir = worktree("one");
	commitIn(dir, { "mine.txt": "m" }, "mine");
	expect(run(dir, "land").status).toBe(0);
	installHooks({
		"pre-commit": `case "$*" in --gates=range) echo range >> ${shellQuote(ran)} ;; esac`,
	});

	const r = run(dir, "land");

	expect(r.status, r.stderr).toBe(0);
	expect(r.stderr).toContain("nothing to land");
	expect(fs.existsSync(ran)).toBe(false);
});

it("skips the range run where HEAD already sits on main (#8106)", () => {
	const ran = path.join(tmp, "range-ran");
	expect(run(main, "cut", "one").status).toBe(0);
	const dir = worktree("one");
	installHooks({
		"pre-commit": `case "$*" in --gates=range) echo range >> ${shellQuote(ran)} ;; esac`,
	});

	const r = run(dir, "land");

	expect(r.status, r.stderr).toBe(0);
	expect(r.stderr).toContain("nothing to land");
	expect(fs.existsSync(ran)).toBe(false);
	expect(queueTip()).toBe("");
});

it("lands, saying the range run judged nothing, where no pre-commit hook is installed, as a commit there runs none (#8106)", () => {
	expect(run(main, "cut", "one").status).toBe(0);
	const dir = worktree("one");
	commitIn(dir, { "mine.txt": "m" }, "mine");
	landOnOrigin({ "theirs.txt": "t" });
	installHooks({});

	const r = run(dir, "land");

	expect(r.status, r.stderr).toBe(0);
	expect(r.stderr).toContain("so the range run judged nothing");
	expect(queueTip()).toBe(git(dir, "rev-parse", "HEAD"));
	expect(isolatedLeft(dir)).toEqual([]);
});
