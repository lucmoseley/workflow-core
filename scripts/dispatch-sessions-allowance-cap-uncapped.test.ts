// @vitest-environment node
import { describe, expect, it } from "vitest";
import { CAP_SET, dispatchFixture } from "./lib/dispatch-sessions-testkit.ts";

const fx = dispatchFixture();

const { stubClaude, readLaunches, costTable, runCore } = fx;

describe("the allowance cap (#371)", () => {
	it("launches the whole set below both thresholds", async () => {
		stubClaude({ week: "98", session: "89" });
		const r = await runCore(CAP_SET, costTable());
		expect(r.code).toBe(0);
		expect(r.stdout).toContain("Allowance OK: week 98%, session 89%.");
		expect(readLaunches()).toHaveLength(3);
	});

	it("--force skips the cap and launches the whole set", async () => {
		stubClaude({ session: "90" });
		const r = await runCore(["--force", ...CAP_SET], costTable());
		expect(r.code).toBe(0);
		expect(r.stderr).not.toContain("CAPPED");
		expect(readLaunches()).toHaveLength(3);
	});
});
