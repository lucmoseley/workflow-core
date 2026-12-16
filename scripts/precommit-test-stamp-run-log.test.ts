// @vitest-environment node
// #8184

import { expect, it } from "vitest";
import { fixture } from "./lib/precommit-test-stamp-testkit.ts";

it("prints the pre-lock run's start and green lines, and logs its milliseconds, the pre-lock run's hook row and the one hook row its commit ran (#8054)", () => {
	const f = fixture();
	f.edit("a.txt", "changed\n");
	const r = f.commitPaths({ stepMs: 1300 });
	expect(r.code, r.out).toBe(0);
	expect(r.out).toContain(
		"commit-paths: running 'sh stub.sh' before the commit takes the index lock.",
	);
	expect(r.out).toContain("commit-paths: 'sh stub.sh' is green (1.3s)");
	expect(r.commitRun).toMatchObject({
		outcome: "committed",
		pre_lock_ms: 1300,
		pre_lock: { kind: "hook", route: "commit-paths", outcome: "passed" },
	});
	expect(r.hookRuns).toEqual([
		expect.objectContaining({
			route: "commit-paths",
			run_id: r.commitRun?.run_id,
			outcome: "passed",
		}),
	]);
});
