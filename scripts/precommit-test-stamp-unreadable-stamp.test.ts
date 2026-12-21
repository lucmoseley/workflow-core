// @vitest-environment node
// #8184

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { fixture, reason, temps } from "./lib/precommit-test-stamp-testkit.ts";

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
