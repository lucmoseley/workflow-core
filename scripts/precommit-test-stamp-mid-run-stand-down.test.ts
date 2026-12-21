// @vitest-environment node
// #5569

import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import {
	buildOtherCommit,
	fixture,
	STUB,
} from "./lib/precommit-test-stamp-testkit.ts";

it("stands down where another commit to a path this commit does not name lands while the pre-lock run goes", () => {
	const f = fixture();
	f.edit("a.txt", "changed\n");
	fs.writeFileSync(
		path.join(f.root, "stub-mid.sh"),
		buildOtherCommit("c.txt", "theirs\\n"),
	);
	const r = f.commitPaths();
	expect(r.code, r.out).toBe(0);
	expect(r.landed).toBe(true);
	expect(r.runs).toEqual(["lock=0 stamp=unset staged=a.txt"]);
	expect(f.git("log", "-1", "--format=%s", "HEAD~1").trim()).toBe("other");
	expect(r.leftInGitDir).toEqual([]);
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

it("stands down where another commit to a named path lands while the pre-lock run goes, leaving what this commit adds unchanged", () => {
	const f = fixture();
	f.edit("a.txt", "changed\n");
	fs.writeFileSync(
		path.join(f.root, "stub-mid.sh"),
		buildOtherCommit("a.txt", "theirs\\n"),
	);
	const r = f.commitPaths();
	expect(r.code, r.out).toBe(0);
	expect(r.landed).toBe(true);
	expect(r.runs).toEqual(["lock=0 stamp=unset staged=a.txt"]);
	expect(f.git("show", "HEAD:a.txt")).toBe("changed\n");
	expect(r.leftInGitDir).toEqual([]);
});
