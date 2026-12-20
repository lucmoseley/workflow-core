// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	agentsListing,
	dispatchFixture,
	writeCache,
} from "./lib/dispatch-sessions-testkit.ts";

const fx = dispatchFixture();
const { stubClaude, runCore, readLaunches } = fx;

describe("--force and --force-memory split (#299)", () => {
	const fullSession = (): Record<string, string> => {
		const configDir = path.join(fx.dir, "full-session-config");
		writeCache(configDir, { session: 100, weeklyAll: 12 });
		return { CLAUDE_CONFIG_DIR: configDir };
	};
	const lowMemory = () => {
		stubClaude({ agentsJson: agentsListing(true) });
		fs.writeFileSync(fx.meminfo, "MemAvailable:    10 kB\n");
	};

	it("--force alone leaves the memory re-read armed", async () => {
		lowMemory();
		const r = await runCore(["--force", "sonnet", "/implement 341"]);
		expect(r.code).toBe(0);
		expect(r.stderr).toContain("REFUSED: /implement 341");
		expect(r.stderr).toContain("--force-memory overrides it");
		expect(readLaunches()).toHaveLength(0);
	});

	it("--force launches every member past a full session bar, not refusing each", async () => {
		stubClaude({});
		const r = await runCore(
			["--force", "sonnet", "/implement 341", "opus", "/wayfinder 1114"],
			fullSession(),
		);
		expect(r.code).toBe(0);
		expect(r.stderr).not.toContain("REFUSED");
		expect(readLaunches()).toHaveLength(2);
	});

	it("--force-memory alone leaves the allowance gate armed", async () => {
		stubClaude({});
		const r = await runCore(
			["--force-memory", "sonnet", "/implement 341"],
			fullSession(),
		);
		expect(r.code).toBe(3);
		expect(r.stderr).toContain("session allowance 100% used");
		expect(readLaunches()).toHaveLength(0);
	});

	it("--force-memory alone leaves the duplicate drop armed", async () => {
		stubClaude({});
		await runCore(["sonnet", "/implement 341"]);
		const r = await runCore(["--force-memory", "sonnet", "/implement 341"]);
		expect(r.code).toBe(4);
		expect(r.stderr).toContain("dropped: /implement 341");
		expect(r.stderr).toContain(
			"every member of this set is already dispatched",
		);
		expect(readLaunches()).toHaveLength(1);
	});

	it("--force --force-memory together skip all three gates, as the old --force did", async () => {
		stubClaude({ agentsJson: agentsListing(true) });
		await runCore(["sonnet", "/implement 341"]);
		fs.writeFileSync(fx.meminfo, "MemAvailable:    10 kB\n");
		const r = await runCore(
			["--force", "--force-memory", "sonnet", "/implement 341"],
			fullSession(),
		);
		expect(r.code).toBe(0);
		expect(r.stderr).not.toContain("REFUSED");
		expect(readLaunches()).toHaveLength(2);
	});
});
