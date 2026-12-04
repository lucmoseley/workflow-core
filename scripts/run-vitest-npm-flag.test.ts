// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	isolateEach,
	npmRun,
	REAL_CHILD_TIMEOUT_MS,
} from "./lib/run-vitest-testkit.ts";

isolateEach();

describe("a runner flag npm swallowed, launched through `npm run` (#2284)", {
	timeout: REAL_CHILD_TIMEOUT_MS,
}, () => {
	it("refuses a --queue written without --, naming the form that queues, and runs nothing", async () => {
		const result = await npmRun(["--queue"]);
		expect(result.code).toBe(1);
		expect(result.stderr).toContain("\n  npm run t -- --queue\n");
		expect(result.ran).toBe(false);
	});

	it("puts a swallowed flag's value back after it, past the words the script bakes in", async () => {
		const result = await npmRun(["--retest", "a.test.ts"], " --changed");
		expect(result.code).toBe(1);
		expect(result.stderr).toContain("\n  npm run t -- --retest a.test.ts\n");
		expect(result.ran).toBe(false);
	});

	it.each([
		[["--changed", "--adopt", "x"], "--changed and --adopt"],
		[["--adopt", "x", "--retest", "a.test.ts"], "--adopt and --retest"],
		[["--retest", "a.test.ts", "--changed"], "--retest and --changed"],
	])(
		"refuses %j, naming its selection flags in argv order, and runs nothing (#2764)",
		async (args, named) => {
			const result = await npmRun(["--", ...args]);
			expect(result.code).toBe(1);
			expect(result.stderr).toContain(`${named} each pick the run's tests`);
			expect(result.ran).toBe(false);
		},
	);
});
