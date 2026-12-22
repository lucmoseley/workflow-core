// @vitest-environment node
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	dispatchFixture,
	writeCache,
} from "./lib/dispatch-sessions-testkit.ts";

const fx = dispatchFixture();

const { stubClaude, launchArgv, readArgvLines, runCore } = fx;

describe("the cheap allowance probe (#2306)", () => {
	const probed = () => readArgvLines().some((l) => l.includes("-p /usage"));
	const readFileText = (name: string) =>
		fs.existsSync(path.join(fx.dir, name))
			? fs.readFileSync(path.join(fx.dir, name), "utf8").trim()
			: null;

	it("launches without probing while both cached bars are fresh", async () => {
		const configDir = path.join(fx.dir, "fresh-config");
		writeCache(configDir, { session: 40, weeklyAll: 50 });
		stubClaude({});
		const r = await runCore(["/implement 341"], {
			CLAUDE_CONFIG_DIR: configDir,
		});
		expect(r.code).toBe(0);
		expect(probed()).toBe(false);
		expect(r.stdout).toContain("Allowance OK: week 50%, session 40%.");
		expect(launchArgv()).toBeDefined();
	});

	it.each([
		["off", "sonnet"],
		["on", "opus"],
	])(
		"probes on the routing file's cheap job row, burn mode %s",
		async (burn, model) => {
			if (burn === "on") fs.writeFileSync(path.join(fx.dir, "burn-mode"), "");
			stubClaude({});
			expect((await runCore(["/implement 341"])).code).toBe(0);
			const probe = readArgvLines().find((l) => l.includes("-p /usage"));
			expect(probe).toContain(`--model ${model} --effort medium`);
		},
	);

	it.each([
		["a stale", Date.now() - 10 * 60 * 1000],
		["an absent", null],
	])(
		"stops a probe on %s cache once its stamp moves, then reads the refreshed bars",
		async (_, fetchedAtMs) => {
			const configDir = path.join(fx.dir, "refreshed-config");
			if (fetchedAtMs !== null)
				writeCache(configDir, { session: 70, weeklyAll: 80 }, fetchedAtMs);
			stubClaude({
				probeRefreshes: { configDir, session: 41, week: 51 },
				probeHangs: true,
			});
			const r = await runCore(["/implement 341"], {
				CLAUDE_CONFIG_DIR: configDir,
			});
			expect(r.code).toBe(0);
			expect(probed()).toBe(true);
			expect(readFileText("probe-ended")).toBeNull();
			expect(r.stdout).toContain("Allowance OK: week 51%, session 41%.");
		},
	);

	it("runs a probe whose stamp never moves to its end and reads its printed bars", async () => {
		const configDir = path.join(fx.dir, "stuck-config");
		writeCache(
			configDir,
			{ session: 70, weeklyAll: 80 },
			Date.now() - 10 * 60 * 1000,
		);
		stubClaude({ week: "3", session: "12" });
		const r = await runCore(["/implement 341"], {
			CLAUDE_CONFIG_DIR: configDir,
		});
		expect(r.code).toBe(0);
		expect(readFileText("probe-ended")).toBe("ended");
		expect(r.stdout).toContain("Allowance OK: week 3%, session 12%.");
	});

	it("runs the probe with stdin at EOF and from a directory outside any repo", async () => {
		stubClaude({});
		await runCore(["/implement 341"]);
		expect(readFileText("probe-stdin")).toBe("eof 1");
		const cwd = readFileText("probe-cwd") ?? "";
		const git = spawnSync("git", ["-C", cwd, "rev-parse", "--git-dir"]);
		expect(git.status).not.toBe(0);
	});
});
