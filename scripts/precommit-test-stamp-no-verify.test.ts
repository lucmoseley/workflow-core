// @vitest-environment node
// #8184

import { expect, it } from "vitest";
import { fixture } from "./lib/precommit-test-stamp-testkit.ts";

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
