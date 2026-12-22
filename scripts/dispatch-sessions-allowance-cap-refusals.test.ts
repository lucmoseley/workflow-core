// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { coreFile } from "./lib/core-path-testkit.ts";
import { dispatchFixture } from "./lib/dispatch-sessions-testkit.ts";
import { printedResets } from "./lib/usage-probe-fake.ts";

const fx = dispatchFixture();

const { stubClaude, readLaunches, runCore, run } = fx;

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

	it("refuses, exit 3, naming the weekly bar's own reset once it reads 100%", async () => {
		stubClaude({ week: "100" });
		const r = await runCore(set, table());
		expect(r.code).toBe(3);
		expect(r.stderr).toContain(
			`weekly allowance 100% used (threshold 99%), resets ${printedResets.week} — the bar is full`,
		);
		expect(readLaunches()).toHaveLength(0);
	});

	it("refuses, exit 3, naming the full bar once it reads 100%", () => {
		stubClaude({ session: "100" });
		const r = run(set, table());
		expect(r.code).toBe(3);
		expect(r.stderr).toContain(
			`session allowance 100% used (threshold 90%), resets ${printedResets.session} — the bar is full`,
		);
		expect(r.stderr).not.toContain("projected to spend");
		expect(readLaunches()).toHaveLength(0);
	});

	it("refuses rather than guessing where the cost table is unreadable, saying the allowance cap cannot be sized and launching nothing", async () => {
		stubClaude({ session: "92" });
		const r = await runCore(set, {
			WFC_SESSION_COST_TABLE: path.join(fx.dir, "no-such-table.json"),
		});
		expect(r.code).toBe(3);
		expect(r.stderr).toContain("the allowance cap cannot be sized");
		expect(r.stderr).toContain(
			`the session cost table is unreadable — build it: node ${coreFile("scripts/measure-session-cost.js")} --write`,
		);
		expect(readLaunches()).toHaveLength(0);
	});

	it("refuses rather than guessing where the running sessions cannot be listed, and launches nothing", async () => {
		stubClaude({ session: "92", agentsJson: "not json" });
		const r = await runCore(set, table());
		expect(r.code).toBe(3);
		expect(r.stderr).toContain("running sessions unreadable");
		expect(readLaunches()).toHaveLength(0);
	});
});
