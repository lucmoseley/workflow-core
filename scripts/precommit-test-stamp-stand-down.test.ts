// @vitest-environment node
// #5569

import { expect, it } from "vitest";
import { fixture, STUB } from "./lib/precommit-test-stamp-testkit.ts";

it("stands down after a green pre-lock run on a commit naming a new file", () => {
	const f = fixture();
	f.edit("new.txt", "new\n");
	const r = f.commitPaths();
	expect(r.code, r.out).toBe(0);
	expect(r.landed).toBe(true);
	expect(r.runs).toEqual(["lock=0 stamp=unset staged=new.txt"]);
});

it("stands down after a green pre-lock run on a commit naming a deletion", () => {
	const f = fixture();
	f.edit("b.txt", null);
	const r = f.commitPaths();
	expect(r.code, r.out).toBe(0);
	expect(r.landed).toBe(true);
	expect(r.runs).toEqual(["lock=0 stamp=unset staged=b.txt"]);
});

it("stands down after a green pre-lock run on an unborn branch's first commit, which holds the suite it runs", () => {
	const f = fixture({ born: false });
	f.edit("a.txt", "first\n");
	f.edit("stub.sh", STUB);
	const r = f.commitPaths();
	expect(r.code, r.out).toBe(0);
	expect(r.landed).toBe(true);
	expect(r.runs).toEqual(["lock=0 stamp=unset staged=a.txt,stub.sh"]);
	expect(r.otherWorktrees).toEqual([]);
});
