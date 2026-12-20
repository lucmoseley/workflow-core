// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	adoptWith,
	buildEnvSkippingPypdfProbe,
	CORE,
	fakeClaude,
	init,
	made,
	repo,
	SCRIPT,
} from "./init-adopter-fixture.ts";
import { refusalOf } from "./lib/claude-plugin-fake.ts";
import { runInProcess } from "./lib/run-in-process.js";

describe("init in a fresh repository", () => {
	describe("materialising the plugin (#75)", () => {
		it("runs marketplace add then install then update, not just settingsKeys, by default (#103)", () => {
			const { dir } = repo();
			const log = path.join(dir, "claude-calls.log");
			const claude = fakeClaude({ log });
			const r = runInProcess(
				SCRIPT,
				[
					"--root",
					dir,
					"--plugin-root",
					CORE,
					"--founder",
					"A",
					"--no-tracker",
				],
				{
					cwd: dir,
					env: {
						...buildEnvSkippingPypdfProbe(),
						WFC_CLAUDE_BIN: claude,
					},
				},
			);
			expect(r.status).toBe(0);
			const calls = fs.readFileSync(log, "utf8").split("\n").filter(Boolean);
			expect(calls).toEqual([
				`plugin marketplace add ${CORE} --scope project`,
				"plugin install workflow-core@workflow-core -y --scope project",
				"plugin update workflow-core@workflow-core --scope project -y",
				"plugin details workflow-core@workflow-core",
			]);
			expect(r.stdout).toContain(
				"installed workflow-core@workflow-core — hooks and skills now load with no --plugin-dir",
			);
			const settings = JSON.parse(
				fs.readFileSync(path.join(dir, ".claude/settings.json"), "utf8"),
			);
			expect(settings.enabledPlugins).toHaveProperty(
				"workflow-core@workflow-core",
				true,
			);
		});

		const initMeasuring = (dir: string) => {
			const bin = fakeClaude({ alwaysOn: "2,273" });
			const env = { ...buildEnvSkippingPypdfProbe(), WFC_CLAUDE_BIN: bin };
			const r = runInProcess(
				SCRIPT,
				[
					"--root",
					dir,
					"--plugin-root",
					CORE,
					"--founder",
					"A",
					"--no-tracker",
				],
				{ cwd: dir, env },
			);
			expect(r.status).toBe(0);
			return env;
		};
		const costTable = ".claude/plugin-context-cost.json";
		const coreId = "workflow-core@workflow-core";

		it("seeds the core's context-cost row, so the budget check raises no unpriced-plugin WARN on it (#679)", () => {
			const { dir } = repo();
			const env = initMeasuring(dir);
			const table = JSON.parse(
				fs.readFileSync(path.join(dir, costTable), "utf8"),
			);
			expect(table.plugins[coreId].tokens).toBe(2273);
			const budget = runInProcess(
				path.join(CORE, "scripts/check-context-budget.js"),
				["--root", dir, "--json"],
				{ cwd: dir, env },
			);
			const findings: { tag: string }[] = JSON.parse(budget.stdout).findings;
			expect(findings.filter((f) => f.tag === "UNPRICED-PLUGIN")).toEqual([]);
		});

		it("adds only the missing row on a re-run over an adopter's own table (#679)", () => {
			const { dir } = repo();
			const own = {
				about: "the adopter's own words",
				plugins: { "other@m": { tokens: 105, measured: "2026-01-01" } },
			};
			const text = `${JSON.stringify(own, null, "\t")}\n`;
			fs.mkdirSync(path.join(dir, ".claude"));
			fs.writeFileSync(path.join(dir, costTable), text);
			initMeasuring(dir);
			const after = JSON.parse(
				fs.readFileSync(path.join(dir, costTable), "utf8"),
			);
			expect(after.plugins[coreId].tokens).toBe(2273);
			delete after.plugins[coreId];
			expect(`${JSON.stringify(after, null, "\t")}\n`).toBe(text);
		});

		it("keeps `ref` in the final settings.json on a url source, despite the install's own rewrite", () => {
			const { dir } = repo();
			const configDir = fs.mkdtempSync(
				path.join(os.tmpdir(), "adopter-config-"),
			);
			made.push(configDir);
			const log = path.join(dir, "claude-calls.log");
			const claude = fakeClaude({ log });
			const r = adoptWith(
				[
					"--root",
					dir,
					"--plugin-root",
					CORE,
					"--founder",
					"A",
					"--no-tracker",
					"--marketplace-ref",
					"v1.1.0",
				],
				{
					cwd: dir,
					env: {
						...buildEnvSkippingPypdfProbe(),
						WFC_CLAUDE_BIN: claude,
						CLAUDE_CONFIG_DIR: configDir,
					},
				},
			);
			expect(r.status).toBe(0);
			const settings = JSON.parse(
				fs.readFileSync(path.join(dir, ".claude/settings.json"), "utf8"),
			);
			expect(
				settings.extraKnownMarketplaces["workflow-core"].source,
			).toMatchObject({ source: "url", ref: "v1.1.0" });
			const calls = fs.readFileSync(log, "utf8").split("\n").filter(Boolean);
			expect(calls[0]).toMatch(
				/^plugin marketplace add .*#v1\.1\.0 --scope project$/,
			);
		});

		it("skips it under --no-plugin-install, saying so", () => {
			const { dir } = repo();
			const log = path.join(dir, "claude-calls.log");
			const claude = fakeClaude({ log });
			const r = adoptWith(
				[
					"--root",
					dir,
					"--plugin-root",
					CORE,
					"--founder",
					"A",
					"--no-tracker",
					"--no-plugin-install",
				],
				{
					cwd: dir,
					env: {
						...buildEnvSkippingPypdfProbe(),
						WFC_CLAUDE_BIN: claude,
					},
				},
			);
			expect(r.status).toBe(0);
			expect(fs.existsSync(log)).toBe(false);
			expect(r.stdout).toContain(
				"skipped materialising the plugin — --no-plugin-install",
			);
		});

		it("names the fallback command rather than failing the bootstrap, on a claude that refuses", () => {
			const { dir } = repo();
			const stub = path.dirname(fakeClaude({ refuse: true }));
			const { WFC_CLAUDE_BIN: _unused, ...withoutClaudeBin } = process.env;
			const r = adoptWith(
				[
					"--root",
					dir,
					"--plugin-root",
					CORE,
					"--founder",
					"A",
					"--no-tracker",
				],
				{
					cwd: dir,
					// #775
					env: {
						...withoutClaudeBin,
						// claude-route-exempt: #3559
						PATH: `${stub}${path.delimiter}${process.env.PATH}`,
					},
				},
			);
			expect(r.status).toBe(0);
			expect(r.stdout).toContain(
				`FAILED materialising the plugin: ${refusalOf(CORE)}`,
			);
			expect(r.stdout).toContain(
				`claude plugin marketplace add ${CORE} --scope project && ` +
					"claude plugin install workflow-core@workflow-core -y --scope project && " +
					"claude plugin update workflow-core@workflow-core --scope project -y",
			);
		});

		it("refuses as a bad argument, naming both names and the fix, on a --marketplace that doesn't match the manifest (#90)", () => {
			const { dir } = repo();
			const r = init(
				dir,
				"--founder",
				"A",
				"--no-tracker",
				"--marketplace",
				"not-what-the-manifest-says",
			);
			expect(r.status).toBe(2);
			expect(r.stderr).toContain('"not-what-the-manifest-says"');
			expect(r.stderr).toContain('"workflow-core"');
			expect(r.stderr).toContain("Pass --marketplace workflow-core");
			expect(fs.existsSync(path.join(dir, ".claude"))).toBe(false);
		});

		it("is unaffected where the caller's marketplace name already matches the manifest", () => {
			const { dir } = repo();
			const r = init(
				dir,
				"--founder",
				"A",
				"--no-tracker",
				"--marketplace",
				"workflow-core",
			);
			expect(r.status).toBe(0);
		});

		it("prints what it would run under --dry-run, without a claude on PATH", () => {
			const { dir } = repo();
			const r = adoptWith(
				[
					"--root",
					dir,
					"--plugin-root",
					CORE,
					"--founder",
					"A",
					"--no-tracker",
					"--dry-run",
				],
				{ cwd: dir, env: { ...buildEnvSkippingPypdfProbe(), PATH: "" } },
			);
			expect(r.status).toBe(0);
			expect(r.stdout).toContain(
				"would  materialise workflow-core@workflow-core (claude plugin marketplace add → install → update)",
			);
			expect(r.stdout).toContain(
				"would   add the workflow-core@workflow-core row to .claude/plugin-context-cost.json",
			);
		});
	});
});
