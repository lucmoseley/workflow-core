// @vitest-environment node
// #8184

import { expect, it } from "vitest";
import { fixture, reason } from "./lib/precommit-test-stamp-testkit.ts";

it("runs the test in the lock on a stamp whose key does not match, saying so, and keeps the variable from it", () => {
	const f = fixture();
	f.stage("a.txt", "changed\n");
	const stamp = f.stamp();
	f.stage("a.txt", "changed again\n");
	const r = f.commit(stamp);
	expect(r.code).toBe(0);
	expect(r.landed).toBe(true);
	expect(r.runs).toEqual(["lock=1 stamp=unset staged=a.txt"]);
	expect(r.out).toContain(reason("changes that do not match"));
});
