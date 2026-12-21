// @vitest-environment node
// #8184

import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import {
	fixture,
	writeUnsavedEdits,
} from "./lib/precommit-test-stamp-testkit.ts";

it("runs the in-lock suite on HEAD plus the commit's staged paths alone, so unsaved files outside the commit cannot refuse a plain git commit (#1766)", () => {
	const f = fixture();
	writeUnsavedEdits(f);
	f.stage("a.txt", "changed\n");
	const r = f.commit();
	expect(r.code, r.out).toBe(0);
	expect(r.landed).toBe(true);
	expect(r.runs).toEqual(["lock=1 stamp=unset staged=a.txt"]);
	expect(fs.readFileSync(path.join(f.root, "b.txt"), "utf8")).toBe("broken\n");
	expect(r.otherWorktrees).toEqual([]);
});

it("refuses an in-lock red on the commit's own paths, blaming no file outside them (#1766)", () => {
	const f = fixture();
	f.stage("a.txt", "changed\n");
	f.stage("b.txt", "broken\n");
	const r = f.commit();
	expect(r.code).toBe(1);
	expect(r.landed).toBe(false);
	expect(r.out).toContain("stub: b.txt is broken");
	expect(r.out).toContain(
		"pre-commit: the declared test command is RED — 'sh stub.sh' — so this commit is refused.",
	);
	expect(r.out).toContain(
		"It ran on HEAD plus this commit's own changes, so no unsaved edit outside them reached it (#1766)",
	);
	expect(r.out).not.toContain("mantahostels#273");
	expect(r.otherWorktrees).toEqual([]);
});

it("runs the in-lock suite in the checkout where no worktree can be made, saying so, and its red names mantahostels#273 (#1766)", () => {
	const f = fixture();
	fs.writeFileSync(path.join(f.root, ".claude/worktrees"), "");
	writeUnsavedEdits(f);
	f.stage("a.txt", "changed\n");
	const r = f.commit();
	expect(r.code).toBe(1);
	expect(r.landed).toBe(false);
	expect(r.out).toContain(
		"no worktree holds this commit's tree alone, so 'sh stub.sh' runs in this checkout.",
	);
	expect(r.out).toContain("stub: b.txt is broken");
	expect(r.out).toContain("mantahostels#273");
});

it("exits 2 where the worktree runner crashes before the suite's verdict (#3808)", () => {
	const f = fixture();
	fs.writeFileSync(
		path.join(f.root, "scripts/lib/isolated-worktree.js"),
		"process.exit(7);\n",
	);
	f.stage("a.txt", "changed\n");
	const r = f.runHook();
	expect(r.stderr).toContain(
		"scripts/lib/isolated-worktree.js failed (exit 7) before the suite gave a verdict",
	);
	expect(r.stderr).toContain("commit again once it runs");
	expect(r.status).toBe(2);
});
