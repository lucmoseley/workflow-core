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
