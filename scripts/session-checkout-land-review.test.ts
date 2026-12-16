// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import {
	buildRegisterFiles,
	checkoutPerCase,
	commitIn,
	DRIVER,
	GUARD,
	git,
	isFresh,
	LIB,
	landOnOrigin,
	libBody,
	main,
	mainTip,
	parents,
	queueTip,
	registerIds,
	reviewIn,
	run,
	worktree,
} from "./lib/session-checkout-testkit.ts";
import { shellQuote } from "./lib/sh-quote.mts";

// code-edges loads: check-guard-registry.js
checkoutPerCase();

it("lands with --review: merges the named main sha, not origin/main past it, re-anchoring the named guard whose library both sides changed and settling a register both sides recorded in (#6504, #7822)", () => {
	const anchors = ".claude/guard-registry-anchors.json";
	landOnOrigin({ ".gitattributes": `${anchors} merge=registry-anchors\n` });
	git(
		main,
		"config",
		"merge.registry-anchors.driver",
		`node ${shellQuote(DRIVER)} %O %A %B`,
	);
	landOnOrigin(
		{
			"CLAUDE.md": `<!-- guard-registry:begin -->\n\n- Pairs hold. **Enforced** (#4514): \`${GUARD}\` denies it.\n\n<!-- guard-registry:end -->\n`,
			[GUARD]: '#!/bin/sh\nsource "$(dirname "$0")/lib/a.sh"\nexit 2\n',
			[LIB]: libBody("a1() { :; }", "a2() { :; }"),
		},
		{ review: true },
	);
	expect(run(main, "cut", "one").status).toBe(0);
	const dir = worktree("one");
	fs.writeFileSync(
		path.join(dir, LIB),
		libBody("a1() { :; }", "mine() { :; }"),
	);
	reviewIn(dir);
	const mine = commitIn(dir, buildRegisterFiles("R10-1"), "mine");
	const read = landOnOrigin(
		{
			[LIB]: libBody("theirs() { :; }", "a2() { :; }"),
			...buildRegisterFiles("R11-1"),
		},
		{ review: true },
	);
	const past = landOnOrigin({
		[LIB]: libBody("later() { :; }", "a2() { :; }"),
	});

	const r = run(dir, "land", "--review", read, GUARD);

	expect(r.status, r.stderr).toBe(0);
	const head = git(dir, "rev-parse", "HEAD");
	expect(parents(dir, head)).toEqual([mine, read]);
	expect(queueTip()).toBe(head);
	expect(mainTip()).toBe(past);
	expect(r.stderr).toContain("1 path(s) re-anchored");
	expect(git(dir, "status", "--porcelain")).toBe("");
	expect(isFresh(dir)).toBe(true);
	expect(registerIds("queue/one")).toEqual(["R11-1", "R10-1"]);
});

it("refuses a --review land naming no guard, a guard without --review, a sha off main, no commit at all, or one HEAD holds", () => {
	expect(run(main, "cut", "one").status).toBe(0);
	const dir = worktree("one");
	const mine = commitIn(dir, { "mine.txt": "m" }, "mine");
	const held = git(dir, "rev-parse", "HEAD~1");

	const bare = run(dir, "land", "--review", held);
	const unflagged = run(dir, "land", GUARD);
	const off = run(dir, "land", "--review", mine, GUARD);
	const tree = git(dir, "rev-parse", "HEAD^{tree}");
	const notCommit = run(dir, "land", "--review", tree, GUARD);
	const holds = run(dir, "land", "--review", held, GUARD);

	for (const r of [bare, unflagged]) {
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(
			"land takes guards only with --review <main-sha>, and --review needs at least one guard",
		);
	}
	expect(off.stderr).toContain(
		`--review names ${mine}, which is no commit of origin/main`,
	);
	expect(notCommit.stderr).toContain(
		`--review names ${tree}, which is no commit of origin/main`,
	);
	expect(holds.stderr).toContain(
		`HEAD holds ${held.slice(0, 9)} already, so no merge of it is left to re-anchor in`,
	);
	for (const r of [off, notCommit, holds]) expect(r.status).toBe(1);
	expect(queueTip()).toBe("");
});

it("settles a register both sides recorded a ruling in, main's entry first, and lands (#7822)", () => {
	expect(run(main, "cut", "one").status).toBe(0);
	const dir = worktree("one");
	commitIn(dir, buildRegisterFiles("R10-1"), "mine");
	landOnOrigin(buildRegisterFiles("R11-1"));

	const r = run(dir, "land");

	expect(r.status, r.stderr).toBe(0);
	expect(registerIds("queue/one")).toEqual(["R11-1", "R10-1"]);
});
