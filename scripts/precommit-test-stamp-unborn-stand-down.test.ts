// @vitest-environment node
// #8184

import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import {
	buildOtherCommit,
	fixture,
	STUB,
} from "./lib/precommit-test-stamp-testkit.ts";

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

it("stands down where another commit gives an unborn branch its first commit, to a path this commit does not name, while the pre-lock run goes", () => {
	const f = fixture({ born: false });
	f.edit("a.txt", "first\n");
	f.edit("stub.sh", STUB);
	fs.writeFileSync(
		path.join(f.root, "stub-mid.sh"),
		buildOtherCommit("c.txt", "theirs\\n"),
	);
	const r = f.commitPaths();
	expect(r.code, r.out).toBe(0);
	expect(r.landed).toBe(true);
	expect(r.runs).toEqual(["lock=0 stamp=unset staged=a.txt,stub.sh"]);
	expect(f.git("log", "-1", "--format=%s", "HEAD~1").trim()).toBe("other");
});
