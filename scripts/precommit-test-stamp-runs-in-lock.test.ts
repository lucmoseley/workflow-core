// @vitest-environment node
// #8184

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { fixture, reason, temps } from "./lib/precommit-test-stamp-testkit.ts";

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

it("runs the test in the lock on a matching stamp outside the hook's git directory, saying so", () => {
	const f = fixture();
	f.stage("a.txt", "changed\n");
	const outside = fs.mkdtempSync(path.join(os.tmpdir(), "test-stamp-out-"));
	temps.push(outside);
	const r = f.commit(f.stamp(path.join(outside, "stamp")));
	expect(r.code).toBe(0);
	expect(r.landed).toBe(true);
	expect(r.runs).toEqual(["lock=1 stamp=unset staged=a.txt"]);
	expect(r.out).toContain(
		reason("stamp unreadable or outside this checkout's git directory"),
	);
});

it("runs the test in the lock on a matching stamp in a linked worktree's git directory, saying so", () => {
	const f = fixture();
	f.git("worktree", "add", "-q", "--detach", path.join(f.root, ".wt"));
	f.stage("a.txt", "changed\n");
	const sibling = execFileSync("git", ["rev-parse", "--absolute-git-dir"], {
		cwd: path.join(f.root, ".wt"),
		encoding: "utf8",
	}).trim();
	const r = f.commit(f.stamp(path.join(sibling, "stamp")));
	expect(r.code).toBe(0);
	expect(r.landed).toBe(true);
	expect(r.runs).toEqual(["lock=1 stamp=unset staged=a.txt"]);
	expect(r.out).toContain(
		reason("stamp unreadable or outside this checkout's git directory"),
	);
});

it("runs the test in the lock on a stamp naming no file, saying so", () => {
	const f = fixture();
	f.stage("a.txt", "changed\n");
	const r = f.commit(path.join(f.gitDir, "no-such-stamp"));
	expect(r.code).toBe(0);
	expect(r.landed).toBe(true);
	expect(r.runs).toEqual(["lock=1 stamp=unset staged=a.txt"]);
	expect(r.out).toContain(
		reason("stamp unreadable or outside this checkout's git directory"),
	);
});
