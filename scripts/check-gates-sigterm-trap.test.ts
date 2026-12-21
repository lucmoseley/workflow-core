// @vitest-environment node

import { describe, expect, it } from "vitest";
import { gatedOn, run, stubGh } from "./lib/check-gates-testkit.ts";

describe("a segment that owes a repair", () => {
	it("holds the budget against a command that traps SIGTERM (#2656)", () => {
		const started = Date.now();
		const r = run(
			["--timeout", "1"],
			stubGh([{ number: 2491, body: gatedOn("trap '' TERM; sleep 20") }]),
		);
		expect(r.out).toContain("[OVER-BUDGET]");
		// guess, #2656
		expect(Date.now() - started).toBeLessThan(15_000);
	});
});
