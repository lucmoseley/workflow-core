// @vitest-environment node
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	dispatchFixture,
	writeCache,
} from "./lib/dispatch-sessions-testkit.ts";
import { printedResets } from "./lib/usage-probe-fake.ts";

const fx = dispatchFixture();

const NOW = Date.now() - 30 * 60 * 1000;
const STALE = NOW - 10 * 60 * 1000;
const AT_NOW = { WFC_NOW: new Date(NOW).toISOString() };
const { stubClaude, launchArgv, readArgvLines, runCore } = fx;

describe("the allowance gate", () => {
	it("refuses once the session bar reads 100%, naming the threshold and reset time and offering --force, and launches nothing", async () => {
		stubClaude({ session: "100" });
		const r = await runCore(["/implement 341"]);
		expect(r.code).toBe(3);
		expect(r.stderr).toContain(
			`session allowance 100% used (threshold 90%), resets ${printedResets.session} — the bar is full`,
		);
		expect(r.stderr).toContain("--force to override");
		expect(readArgvLines().some((l) => l.includes("--bg"))).toBe(false);
	});

	it("--force silences the refusal and spends no probe", async () => {
		stubClaude({ session: "99" });
		const r = await runCore(["--force", "/implement 341"]);
		expect(r.code).toBe(0);
		expect(r.stdout).not.toContain("Allowance OK");
		expect(readArgvLines().some((l) => l.includes("/usage"))).toBe(false);
		expect(readArgvLines().some((l) => l.includes("--bg"))).toBe(true);
	});
});

describe("the allowance gate's JSON source (#280, #294)", () => {
	it("reads the JSON cache over the printed bars when both are fresh", async () => {
		const configDir = path.join(fx.dir, "fresh-config");
		writeCache(configDir, { session: 40, weeklyAll: 50 }, NOW);
		stubClaude({ week: "99", session: "99" });
		const r = await runCore(["/implement 341"], {
			...AT_NOW,
			CLAUDE_CONFIG_DIR: configDir,
		});
		expect(r.code).toBe(0);
		expect(r.stdout).toContain("Allowance OK: week 50%, session 40%.");
	});

	it("falls back to the printed bars when the JSON cache is stale", async () => {
		const configDir = path.join(fx.dir, "stale-config");
		writeCache(configDir, { session: 40, weeklyAll: 50 }, STALE);
		stubClaude({ week: "3", session: "12" });
		const r = await runCore(["/implement 341"], {
			...AT_NOW,
			CLAUDE_CONFIG_DIR: configDir,
		});
		expect(r.code).toBe(0);
		expect(r.stdout).toContain("Allowance OK: week 3%, session 12%.");
	});

	it("refuses with a 'transient' reading where neither source is trustworthy", async () => {
		stubClaude({ week: "not a number", session: "not a number" });
		const r = await runCore(["/implement 341"], AT_NOW);
		expect(r.code).toBe(3);
		expect(r.stderr).toContain("no trustworthy allowance reading");
		expect(r.stderr).toContain("likely transient");
	});

	it("launches without --force on a fresh weekly bar where the account reports no session bar", async () => {
		const configDir = path.join(fx.dir, "weekly-only-config");
		writeCache(configDir, { weeklyAll: 0 }, NOW);
		stubClaude({ session: null });
		const r = await runCore(["/implement 341"], {
			...AT_NOW,
			CLAUDE_CONFIG_DIR: configDir,
		});
		expect(r.code).toBe(0);
		expect(r.stdout).toContain("Allowance OK: week 0%, session not reported.");
		expect(launchArgv()).toBeDefined();
	});

	it("still refuses a stale weekly bar where the account reports no session bar", async () => {
		const configDir = path.join(fx.dir, "weekly-only-stale-config");
		writeCache(configDir, { weeklyAll: 0 }, STALE);
		stubClaude({ session: null, week: "not a number" });
		const r = await runCore(["/implement 341"], {
			...AT_NOW,
			CLAUDE_CONFIG_DIR: configDir,
		});
		expect(r.code).toBe(3);
		expect(r.stderr).toContain("no trustworthy allowance reading");
	});
});
