// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import {
	checkoutPerCase,
	commitIn,
	core,
	git,
	installHooks,
	isolatedLeft,
	landOnOrigin,
	main,
	origin,
	queueTip,
	RANGE_GATE,
	run,
	tmp,
	worktree,
} from "./lib/session-checkout-testkit.ts";

checkoutPerCase();

it("refuses to land from a linked worktree outside the worktrees folder, which has no queue ref, pushing nothing", () => {
	const stray = path.join(tmp, "stray");
	git(main, "worktree", "add", "-q", "--detach", stray, "origin/main");
	git(stray, "config", "user.email", "t@t");
	git(stray, "config", "user.name", "t");
	commitIn(stray, { "mine.txt": "m" }, "mine");

	const r = run(stray, "land");

	expect(r.status).toBe(1);
	expect(r.stderr).toContain(
		`${stray} is no session worktree under ${path.join(main, ".claude", "worktrees")}/, so it has no queue ref to land through`,
	);
	expect(
		git(origin, "for-each-ref", "--format=%(refname)", "refs/heads/queue/"),
	).toBe("");
});

it("refuses to land from the main checkout, naming the cut route, and refuses a land given an argument", () => {
	const r = run(main, "land");
	const extra = run(main, "land", "extra");

	expect(r.status).toBe(1);
	expect(r.stderr).toContain(
		`the main checkout is never landed from — land from your session worktree, or cut one with \`node ${core("session-checkout.js")} cut <session-name>\``,
	);
	expect(extra.status).toBe(2);
	expect(extra.stderr).toContain(
		`usage: node ${core("session-checkout.js")} land`,
	);
});

it("refuses to land a worktree with uncommitted changes, naming them, and pushes nothing", () => {
	expect(run(main, "cut", "one").status).toBe(0);
	const dir = worktree("one");
	commitIn(dir, { "mine.txt": "m" }, "mine");
	fs.writeFileSync(path.join(dir, "mine.txt"), "edited");
	const r = run(dir, "land");

	expect(r.status).toBe(1);
	expect(r.stderr).toContain(
		"uncommitted changes to mine.txt would not land — commit them",
	);
	expect(queueTip()).toBe("");
});

it("refuses to land a worktree on a spike/* branch, naming it, and neither merges nor pushes (#7893)", () => {
	expect(run(main, "cut", "one").status).toBe(0);
	const dir = worktree("one");
	git(dir, "checkout", "-q", "-b", "spike/data");
	commitIn(dir, { "mine.txt": "m" }, "mine");
	landOnOrigin({ "theirs.txt": "t" });
	const before = git(dir, "rev-parse", "HEAD");
	const r = run(dir, "land");

	expect(r.status).toBe(1);
	expect(r.stderr).toContain(
		"spike/data is a spike branch, which is never merged, so it is never landed — push it with `git push origin spike/data` instead",
	);
	expect(git(dir, "rev-parse", "HEAD")).toBe(before);
	expect(queueTip()).toBe("");
});

it("refuses the land, pushing nothing, where the range run's hook is killed before its verdict (#8106)", () => {
	expect(run(main, "cut", "one").status).toBe(0);
	const dir = worktree("one");
	commitIn(dir, { "mine.txt": "m" }, "mine");
	installHooks({
		"pre-commit": 'case "$*" in --gates=range) kill -KILL $$ ;; esac',
	});

	const r = run(dir, "land");

	expect(r.status).toBe(1);
	expect(r.stderr).toContain("the range run refused: its hook");
	expect(r.stderr).toContain("did not run to a verdict");
	expect(queueTip()).toBe("");
	expect(isolatedLeft(dir)).toEqual([]);
});

it("refuses the land, pushing nothing, where the range run's worktree cannot be built (#8106)", () => {
	expect(run(main, "cut", "one").status).toBe(0);
	const dir = worktree("one");
	commitIn(dir, { "mine.txt": "m" }, "mine");
	installHooks({ "pre-commit": RANGE_GATE });
	fs.mkdirSync(path.join(dir, ".claude"), { recursive: true });
	fs.writeFileSync(path.join(dir, ".claude", "worktrees"), "in the way\n");

	const r = run(dir, "land");

	expect(r.status).toBe(1);
	expect(r.stderr).toContain(
		"the range run refused: it could not build its worktree",
	);
	expect(r.stderr).toContain("nothing was pushed");
	expect(queueTip()).toBe("");
});
