// @vitest-environment node
// #5569

import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import {
	buildOtherCommit,
	fixture,
	reason,
} from "./lib/precommit-test-stamp-testkit.ts";

it("writes no stamp where a named file is edited while the pre-lock run goes, saying so, and the hook runs the test in the lock", () => {
	const f = fixture();
	f.edit("a.txt", "changed\n");
	fs.writeFileSync(
		path.join(f.root, "stub-mid.sh"),
		"printf 'edited mid-run\\n' > a.txt\n",
	);
	const r = f.commitPaths();
	expect(r.code, r.out).toBe(0);
	expect(r.landed).toBe(true);
	expect(r.out).toMatch(
		/commit-paths: no pre-lock green for 'sh stub\.sh' — it was green \(\d+\.\ds\), but the commit's own changes moved while it ran\. The commit's hook runs it in the lock instead\./,
	);
	expect(r.out).toContain(reason("no stamp named"));
	expect(r.runs).toEqual([
		"lock=0 stamp=unset staged=a.txt",
		"lock=1 stamp=unset staged=a.txt",
	]);
	expect(r.leftInGitDir).toEqual([]);
});

it("writes no stamp where another commit to a named path changes what this commit adds, and the hook runs the test in the lock", () => {
	const f = fixture();
	f.edit("a.txt", "changed\n");
	f.edit("b.txt", "changed too\n");
	fs.writeFileSync(
		path.join(f.root, "stub-mid.sh"),
		buildOtherCommit("a.txt", "changed\\n"),
	);
	const r = f.commitPaths();
	expect(r.code, r.out).toBe(0);
	expect(r.landed).toBe(true);
	expect(r.out).toContain("but the commit's own changes moved while it ran");
	expect(r.out).toContain(reason("no stamp named"));
	expect(r.runs).toEqual([
		"lock=0 stamp=unset staged=a.txt,b.txt",
		"lock=1 stamp=unset staged=b.txt",
	]);
});
