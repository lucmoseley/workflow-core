// @vitest-environment node
import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { hostPorts } from "./lib/dispatch-sessions-host.js";
import {
	agentsListing,
	dispatchFixture,
} from "./lib/dispatch-sessions-testkit.ts";

const fx = dispatchFixture();
const { stubClaude, readArgvLines, runCore, sleepArgs, readLaunches } = fx;

describe("the launch stagger (mantahostels#2553)", () => {
	it("sleeps WFC_DISPATCH_STAGGER_SECONDS between two launches", async () => {
		stubClaude({});
		const slept: { seconds: string; ms: number }[] = [];
		const r = await runCore(
			["sonnet", "/implement 341", "opus", "/wayfinder 1114"],
			{ WFC_DISPATCH_STAGGER_SECONDS: "0.2" },
			{
				sleep: async (seconds) => {
					const start = performance.now();
					await hostPorts().sleep(seconds);
					slept.push({ seconds, ms: performance.now() - start });
				},
			},
		);
		expect(r.code).toBe(0);
		expect(slept.map((s) => s.seconds)).toEqual(["0.2"]);
		expect(slept[0]?.ms).toBeGreaterThanOrEqual(195);
		expect(readLaunches()).toHaveLength(2);
	});

	it("staggers by the measured 2 seconds when nothing overrides it", async () => {
		stubClaude({});
		const r = await runCore(
			["sonnet", "/implement 341", "opus", "/wayfinder 1114"],
			{ WFC_DISPATCH_STAGGER_SECONDS: "" },
		);
		expect(r.code).toBe(0);
		expect(sleepArgs()).toEqual(["2"]);
		expect(readLaunches()).toHaveLength(2);
	});

	it("never sleeps before the first launch, or after the last", async () => {
		stubClaude({});
		const r = await runCore(["sonnet", "/implement 341"], {
			WFC_DISPATCH_STAGGER_SECONDS: "1",
		});
		expect(r.code).toBe(0);
		expect(readLaunches()).toHaveLength(1);
		expect(sleepArgs()).toEqual([]);
	});

	it("never sleeps under --dry-run", async () => {
		stubClaude({});
		const r = await runCore(
			["--dry-run", "sonnet", "/implement 341", "opus", "/wayfinder 1114"],
			{ WFC_DISPATCH_STAGGER_SECONDS: "1" },
		);
		expect(r.code).toBe(0);
		expect(r.stdout).toContain("would launch");
		expect(sleepArgs()).toEqual([]);
	});

	it("does not stagger after a launch that failed", async () => {
		stubClaude({ launchFails: true });
		const r = await runCore(
			["sonnet", "/implement 341", "opus", "/wayfinder 1114"],
			{ WFC_DISPATCH_STAGGER_SECONDS: "1" },
		);
		expect(r.code).toBe(0);
		expect(r.stderr).toContain("(claude exited 1; not recorded as launched.)");
		expect(readLaunches()).toHaveLength(2);
		expect(sleepArgs()).toEqual([]);
	});

	it("does not stagger a member the re-read refused", async () => {
		stubClaude({
			agentsJson: agentsListing(true),
		});
		fs.writeFileSync(fx.meminfo, "MemAvailable:    10 kB\n");
		const r = await runCore(
			["sonnet", "/implement 341", "opus", "/wayfinder 1114"],
			{ WFC_DISPATCH_STAGGER_SECONDS: "1" },
		);
		expect(r.code).toBe(0);
		expect(r.stderr).toContain("REFUSED: /implement 341");
		expect(r.stderr).toContain("REFUSED: /wayfinder 1114");
		expect(readArgvLines().some((l) => l.includes("--bg"))).toBe(false);
		expect(sleepArgs()).toEqual([]);
	});
});
