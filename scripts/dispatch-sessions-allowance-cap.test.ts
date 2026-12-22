// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	agentsListing,
	dispatchFixture,
} from "./lib/dispatch-sessions-testkit.ts";

const fx = dispatchFixture();

const { stubClaude, readLaunches, runCore } = fx;

describe("the allowance cap (#371)", () => {
	const table = (): Record<string, string> => {
		const file = path.join(fx.dir, "cost-table.json");
		fs.writeFileSync(
			file,
			JSON.stringify({
				n: 1,
				meanUsd: 10,
				quantilesUsd: [1, 10, 30],
				tailRemainderUsd: 20,
				landedByHours: [[1, 1]],
			}),
		);
		return { WFC_SESSION_COST_TABLE: file };
	};
	const set = [
		"sonnet",
		"/implement 341",
		"opus",
		"/wayfinder 1114",
		"sonnet",
		"/implement 353",
	];

	it("launches the prefix that fits and names the cut tail", async () => {
		stubClaude({ session: "90" });
		const r = await runCore(set, table());
		expect(r.code).toBe(0);
		expect(r.stderr).toContain("CAPPED: launching 2 of 3 on the session bar");
		expect(r.stderr).not.toContain("dropped: /wayfinder 1114");
		expect(r.stderr).toContain("dropped: /implement 353");
		expect(r.stdout).not.toContain("Allowance OK");
		expect(readLaunches()).toHaveLength(2);
		expect(readLaunches()[0]).toContain("/implement 341");
	});

	it("names the binding bar's reading, the running sessions and both projections on the CAPPED line", async () => {
		stubClaude({ session: "90", agentsJson: agentsListing(true) });
		const r = await runCore(set, table());
		expect(r.stderr).toContain(
			"CAPPED: launching 1 of 3 on the session bar (90% used, 2 running session(s)\n" +
				"  projected at 9.4 more points, ~4.7 a new session).",
		);
	});

	it("caps on the weekly bar at its own 99% threshold", async () => {
		stubClaude({ week: "99", session: "12" });
		const r = await runCore(set, table());
		expect(r.code).toBe(0);
		expect(r.stderr).toContain("CAPPED: launching 1 of 3 on the weekly bar");
		expect(r.stderr).toContain("dropped: /wayfinder 1114");
		expect(r.stderr).toContain("dropped: /implement 353");
		expect(readLaunches()).toHaveLength(1);
	});

	it("launches the whole set below both thresholds", async () => {
		stubClaude({ week: "98", session: "89" });
		const r = await runCore(set, table());
		expect(r.code).toBe(0);
		expect(r.stdout).toContain("Allowance OK: week 98%, session 89%.");
		expect(readLaunches()).toHaveLength(3);
	});

	it("launches one where the running session's projection alone passes 100% but the bar does not", async () => {
		stubClaude({ session: "96" });
		const r = await runCore(set, table());
		expect(r.code).toBe(0);
		expect(r.stderr).toContain("CAPPED: launching 1 of 3 on the session bar");
		expect(readLaunches()).toHaveLength(1);
	});

	it("--force skips the cap and launches the whole set", async () => {
		stubClaude({ session: "90" });
		const r = await runCore(["--force", ...set], table());
		expect(r.code).toBe(0);
		expect(r.stderr).not.toContain("CAPPED");
		expect(readLaunches()).toHaveLength(3);
	});
});
