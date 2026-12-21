// @vitest-environment node
// #5569

import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import {
	fixture,
	IN_HOOK,
	writeUnsavedEdits,
} from "./lib/precommit-test-stamp-testkit.ts";

it("runs the declared test once through commit-paths, before the lock, on exactly the named paths, and the hook stands down", () => {
	const f = fixture();
	fs.writeFileSync(path.join(f.root, "c.txt"), "theirs\n");
	f.git("add", "-f", "c.txt");
	f.edit("a.txt", "changed\n");
	f.edit("b.txt", "changed too\n");
	const r = f.commitPaths();
	expect(r.code, r.out).toBe(0);
	expect(r.landed).toBe(true);
	expect(r.runs).toEqual(["lock=0 stamp=unset staged=a.txt,b.txt"]);
	expect(r.leftInGitDir).toEqual([]);
});

it("runs the pre-lock suite on HEAD plus the named paths alone, so unsaved files outside the commit cannot refuse it, and the hook stands down (#1760)", () => {
	const f = fixture();
	writeUnsavedEdits(f);
	f.edit("a.txt", "changed\n");
	const r = f.commitPaths();
	expect(r.code, r.out).toBe(0);
	expect(r.landed).toBe(true);
	expect(r.runs).toEqual(["lock=0 stamp=unset staged=a.txt"]);
	expect(r.out).not.toContain(IN_HOOK);
	expect(fs.readFileSync(path.join(f.root, "b.txt"), "utf8")).toBe("broken\n");
	expect(r.otherWorktrees).toEqual([]);
	expect(r.leftInGitDir).toEqual([]);
});

it("runs the pre-lock suite on a named path as on disk, refusing the commit it breaks (#1760)", () => {
	const f = fixture();
	f.edit("a.txt", "changed\n");
	f.edit("b.txt", "broken\n");
	const r = f.commitPaths();
	expect(r.code).toBe(3);
	expect(r.landed).toBe(false);
	expect(r.out).toContain("stub: b.txt is broken");
	expect(r.otherWorktrees).toEqual([]);
});

it("records a pre-lock red as pre-commit refused under --check and runs the message gates after it (#8350)", () => {
	const f = fixture();
	f.edit("a.txt", "changed\n");
	f.edit("b.txt", "broken\n");
	const r = f.commitPaths({ check: true });
	expect(r.code).toBe(3);
	expect(r.landed).toBe(false);
	expect(r.out).toContain("stub: b.txt is broken");
	expect(r.out).toContain("commit-paths: gate pre-commit: refused");
	expect(r.out).toContain("commit-paths: gate prepare-commit-msg: refused");
	expect(r.out).toContain("commit-paths: gate commit-msg: passed");
	expect(r.out).toContain("refused by pre-commit, prepare-commit-msg, so");
});
