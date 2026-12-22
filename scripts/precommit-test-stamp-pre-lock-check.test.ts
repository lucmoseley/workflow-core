// @vitest-environment node
// #5569

import { expect, it } from "vitest";
import { fixture } from "./lib/precommit-test-stamp-testkit.ts";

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
