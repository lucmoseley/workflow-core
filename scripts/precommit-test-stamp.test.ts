// @vitest-environment node

import fs from "node:fs";
import { expect, it } from "vitest";
import { fixture, reason } from "./lib/precommit-test-stamp-testkit.ts";

it("runs the declared test inside the hook, the lock held, where no stamp is named", () => {
	const f = fixture();
	f.stage("a.txt", "changed\n");
	const r = f.commit();
	expect(r.code).toBe(0);
	expect(r.landed).toBe(true);
	expect(r.runs).toEqual(["lock=1 stamp=unset staged=a.txt"]);
	expect(r.out).toContain(reason("no stamp named"));
});

it("stands the test down on a stamp matching the commit's changes, and the commit lands", () => {
	const f = fixture();
	f.stage("a.txt", "changed\n");
	const stamp = f.stamp();
	const r = f.commit(stamp);
	expect(r.code).toBe(0);
	expect(r.landed).toBe(true);
	expect(r.runs).toEqual([]);
	expect(fs.existsSync(stamp)).toBe(true);
});

it("stands down on an unborn branch's first commit with a matching stamp", () => {
	const f = fixture({ born: false });
	f.stage("a.txt", "first\n");
	const r = f.commit(f.stamp());
	expect(r.code).toBe(0);
	expect(r.landed).toBe(true);
	expect(r.runs).toEqual([]);
});

it("applies the same rule on the --no-verify route, through prepare-commit-msg", () => {
	const f = fixture();
	f.stage("a.txt", "changed\n");
	const stood = f.commit(f.stamp(), "--no-verify");
	expect(stood.landed).toBe(true);
	expect(stood.runs).toEqual([]);

	f.stage("a.txt", "changed again\n");
	const ran = f.commit(undefined, "--no-verify");
	expect(ran.landed).toBe(true);
	expect(ran.runs).toEqual(["lock=1 stamp=unset staged=a.txt"]);
});
