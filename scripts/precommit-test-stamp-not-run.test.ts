// @vitest-environment node
// #5569

import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { fixture } from "./lib/precommit-test-stamp-testkit.ts";

it("refuses a red pre-lock run with exit 3, the suite's output and the hook's three lines, before the lock and with the index untouched", () => {
	const f = fixture();
	fs.writeFileSync(path.join(f.root, "stub-red"), "");
	f.edit("a.txt", "changed\n");
	f.edit("new.txt", "new\n");
	const r = f.commitPaths();
	expect(r.code).toBe(3);
	expect(r.landed).toBe(false);
	expect(r.indexKept).toBe(true);
	expect(r.runs).toEqual(["lock=0 stamp=unset staged=a.txt,new.txt"]);
	expect(r.out).toContain("stub: the widget is broken");
	expect(r.out).toContain(
		"the declared test command is RED — 'sh stub.sh' — so this commit is refused.",
	);
	expect(r.out).toContain(
		"It ran on HEAD plus this commit's own paths, so no unsaved edit outside them reached it (#1760)",
	);
	expect(r.out).not.toContain("It ran in this checkout");
	expect(r.out).toContain("Fix the failing test and commit again.");
	expect(r.leftInGitDir).toEqual([]);
	expect(r.otherWorktrees).toEqual([]);
});

it("reports a pre-lock run refused before its suite ran as not run with exit 75, never RED, the index untouched — the pair of the red pre-lock exit 3 case (#6037)", () => {
	const f = fixture();
	fs.writeFileSync(path.join(f.root, "stub-refused"), "");
	f.edit("a.txt", "changed\n");
	const r = f.commitPaths();
	expect(r.code).toBe(75);
	expect(r.landed).toBe(false);
	expect(r.indexKept).toBe(true);
	expect(r.out).toContain("run-vitest: REFUSED — load1 still 32.58");
	expect(r.out).toContain(
		"the declared test command did not run — 'sh stub.sh' was refused before its suite ran (exit 75)",
	);
	expect(r.out).toContain("Commit the same paths again once that hold lifts");
	expect(r.out).not.toContain("is RED");
	expect(r.out).not.toContain("Fix the failing test");
	expect(r.otherWorktrees).toEqual([]);
});

it("reports an in-lock run refused before its suite ran as not run, never RED — the pair of the in-lock red on the commit's own paths (#6037)", () => {
	const f = fixture();
	fs.writeFileSync(path.join(f.root, "stub-refused"), "");
	f.stage("a.txt", "changed\n");
	const r = f.commit();
	expect(r.code).toBe(1);
	expect(r.landed).toBe(false);
	expect(r.out).toContain("run-vitest: REFUSED — load1 still 32.58");
	expect(r.out).toContain(
		"pre-commit: the declared test command did not run — 'sh stub.sh' was refused before its suite ran (exit 75)",
	);
	expect(r.out).toContain("Commit again once that hold lifts");
	expect(r.out).not.toContain("is RED");
	expect(r.out).not.toContain("failed (exit");
});

it("reports an in-place in-lock run refused before its suite ran as not run, never RED — the pair of the in-place red naming mantahostels#273 (#6037)", () => {
	const f = fixture();
	fs.writeFileSync(path.join(f.root, ".claude/worktrees"), "");
	fs.writeFileSync(path.join(f.root, "stub-refused"), "");
	f.stage("a.txt", "changed\n");
	const r = f.commit();
	expect(r.code).toBe(1);
	expect(r.landed).toBe(false);
	expect(r.out).toContain(
		"no worktree holds this commit's tree alone, so 'sh stub.sh' runs in this checkout.",
	);
	expect(r.out).toContain(
		"pre-commit: the declared test command did not run — 'sh stub.sh' was refused before its suite ran (exit 75)",
	);
	expect(r.out).not.toContain("is RED");
});
