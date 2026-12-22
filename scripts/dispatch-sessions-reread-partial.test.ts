// @vitest-environment node
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	dispatchFixture,
	writeCache,
} from "./lib/dispatch-sessions-testkit.ts";

const fx = dispatchFixture();
const { stubClaude, launchArgv, runCore } = fx;

describe("the partial launch's edges", () => {
	it("previews the partial set under --dry-run without starting it", async () => {
		stubClaude({});
		await runCore(["/implement 341"]);
		const preview = await runCore([
			"--dry-run",
			"/implement 341",
			"/wayfinder 1114",
		]);
		expect(preview.code).toBe(0);
		expect(preview.stderr).toContain("dropped: /implement 341");
		expect(preview.stdout).toContain("would launch");
		expect(preview.stdout).not.toContain("/implement 341");
	});

	it("refuses an empty prompt, which would desync the drop list", async () => {
		stubClaude({});
		const r = await runCore(["", "/wayfinder 1114"]);
		expect(r.code).toBe(2);
		expect(r.stderr).toContain("may not be empty");
	});
});

describe("the admit-path allowance warning", () => {
	it("names the member and the stale reading, and launches", async () => {
		stubClaude({});
		const r = await runCore(["/implement 341"]);
		expect(r.code).toBe(0);
		expect(r.stderr).toContain("WARNING: /implement 341");
		expect(r.stderr).toContain(
			"session allowance reading is absent — admitting anyway",
		);
		expect(launchArgv()).toContain("--bg");
	});

	it("says nothing on a fresh reading", async () => {
		const configDir = path.join(fx.dir, "fresh-config");
		writeCache(configDir, { session: 40, weeklyAll: 50 });
		stubClaude({});
		const r = await runCore(["/implement 341"], {
			CLAUDE_CONFIG_DIR: configDir,
		});
		expect(r.code).toBe(0);
		expect(r.stderr).not.toContain("WARNING: /implement 341");
		expect(launchArgv()).toContain("--bg");
	});
});
