// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	CONFIG,
	changeLine2,
	commit,
	commitCount,
	expectHeld,
	expectLanded,
	git,
	landHostConfig,
	MONEY,
	mutationHoldFixture,
	readRuns,
	repo,
	report,
	SEED,
	stubDir,
	write,
} from "./lib/mutation-hold-testkit.ts";

mutationHoldFixture();

describe("mutation-hold-gate.js — what the run is given", () => {
	it("hands Stryker a changed .mts file's range, as it does a .js file's", () => {
		write("lib/rates.mts", SEED);
		git("add", "lib/rates.mts");
		report([]);
		expectLanded(commit(["lib/rates.mts"]));
		const [run] = readRuns();
		expect(run.config).toMatchObject({ mutate: ["lib/rates.mts:1-7"] });
	});

	it("passes one line range per changed hunk, and the options the hold controls", () => {
		write(
			MONEY,
			SEED.replace("amount > 100", "amount >= 100").replace(
				"  return amount * 0.2;\n}",
				"  const rate = 0.2;\n  return amount * rate;\n}",
			),
		);
		report([]);
		expectLanded(commit([MONEY]));
		const [run] = readRuns();
		expect(run.argv[0]).toBe("run");
		expect(run.config).toMatchObject({
			mutate: ["lib/money.js:2-2", "lib/money.js:6-7"],
			testRunner: "vitest",
			coverageAnalysis: "perTest",
			reporters: ["json"],
			concurrency: 2,
			incremental: true,
			thresholds: { high: 0, low: 0, break: null },
		});
		const config = run.config as {
			incrementalFile: string;
			jsonReporter: { fileName: string };
		};
		expect(path.isAbsolute(config.incrementalFile)).toBe(true);
		expect(path.isAbsolute(config.jsonReporter.fileName)).toBe(true);
	});

	it.each([
		["stryker.conf.json", "stryker.config.mjs"],
		["stryker.config.mjs", ".stryker.conf.json"],
		[".stryker.config.cjs", ""],
	])(
		"uses the host's %s over %s, overriding only what the hold controls, and never writes it",
		(own, beaten) => {
			const options = {
				testRunner: "vitest",
				coverageAnalysis: "all",
				vitest: { configFile: "vitest.mutation.ts" },
				mutate: ["lib/**"],
				concurrency: 8,
				reporters: ["html", "dashboard"],
				thresholds: { high: 90, low: 80, break: 75 },
			};
			const body = JSON.stringify(options);
			const text = {
				json: body,
				cjs: `module.exports = ${body};\n`,
				mjs: `export default ${body};\n`,
			}[own.split(".").pop() as "json" | "cjs" | "mjs"];
			write(own, text);
			if (beaten)
				write(beaten, 'export default { coverageAnalysis: "off" };\n');
			landHostConfig();
			changeLine2();
			report([]);
			const before = commitCount();
			const r = commit([MONEY]);
			expect(r.status).toBe(0);
			expect(commitCount()).toBe(before + 1);
			const [run] = readRuns();
			expect(run.config).toMatchObject({
				testRunner: "vitest",
				coverageAnalysis: "all",
				vitest: { configFile: "vitest.mutation.ts", pool: "forks" },
				disableTypeChecks: false,
				mutate: ["lib/money.js:2-2"],
				concurrency: 2,
				reporters: ["json"],
				incremental: true,
				thresholds: { high: 0, low: 0, break: null },
			});
			expect(fs.readFileSync(path.join(repo, own), "utf8")).toBe(text);
			expect(git("status", "--porcelain")).toBe("");
		},
	);

	it("runs vitest's forks pool with no type-check rewrite by default, as a test calling process.chdir() or running an executable needs (#5180)", () => {
		changeLine2();
		report([]);
		expectLanded(commit([MONEY]));
		expect(readRuns()[0].config).toMatchObject({
			vitest: { pool: "forks" },
			disableTypeChecks: false,
		});
	});

	it("keeps the pool and type-check rewrite a host config names (#5180)", () => {
		write(
			"stryker.config.json",
			JSON.stringify({
				testRunner: "vitest",
				vitest: { pool: "threads" },
				disableTypeChecks: "lib/**/*.js",
			}),
		);
		landHostConfig();
		changeLine2();
		report([]);
		expect(commit([MONEY]).status).toBe(0);
		expect(readRuns()[0].config).toMatchObject({
			vitest: { pool: "threads" },
			disableTypeChecks: "lib/**/*.js",
		});
	});

	it("ignores every path the worktree links, after the host's own patterns, as Stryker lists a linked directory as a file (#5721)", () => {
		fs.mkdirSync(path.join(repo, ".cache", "shared"), { recursive: true });
		fs.mkdirSync(path.join(repo, ".cache", "run[1]"), { recursive: true });
		write(
			CONFIG,
			JSON.stringify({
				...JSON.parse(fs.readFileSync(path.join(repo, CONFIG), "utf8")),
				worktreeLinks: ["./.cache/shared", ".cache/run[1]", "app"],
			}),
		);
		write(
			"stryker.config.json",
			JSON.stringify({ testRunner: "vitest", ignorePatterns: ["dist"] }),
		);
		landHostConfig();
		changeLine2();
		report([]);
		expect(commit([MONEY]).status).toBe(0);
		const [run] = readRuns();
		expect(run.config.ignorePatterns).toEqual([
			"dist",
			"/node_modules",
			"/.cache/shared",
			"/.cache/run\\[1\\]",
		]);
	});

	it("runs Stryker in place, so a test reads a declared worktreeLinks artefact at its own path (#5768)", () => {
		write(".gitignore", ".claude/worktrees/\nnode_modules/\n.cache/\n");
		write(".cache/fixtures/rates.json", "{}\n");
		write(
			CONFIG,
			JSON.stringify({
				...JSON.parse(fs.readFileSync(path.join(repo, CONFIG), "utf8")),
				worktreeLinks: [".cache/fixtures"],
			}),
		);
		landHostConfig();
		fs.writeFileSync(path.join(stubDir, "reads"), ".cache/fixtures/rates.json");
		changeLine2();
		report([]);
		expect(commit([MONEY]).status).toBe(0);
		expect(readRuns()[0].config).toMatchObject({ inPlace: true });
	});

	it("refuses a red initial run where a test reads a path the worktree does not link (#5768)", () => {
		fs.writeFileSync(path.join(stubDir, "reads"), ".cache/fixtures/rates.json");
		changeLine2();
		report([]);
		const r = commit([MONEY]);
		expectHeld(r);
		expect(r.stderr).toContain("initial test run is RED");
	});

	it("reads no host config the commit's tree lacks", () => {
		write("stryker.config.json", JSON.stringify({ coverageAnalysis: "off" }));
		changeLine2();
		report([]);
		expectLanded(commit([MONEY]));
		expect(readRuns()[0].config).toMatchObject({ coverageAnalysis: "perTest" });
	});

	it.each([
		[
			"stryker.config.mjs",
			"export const x = 1;\n",
			"exports no options object",
		],
		["stryker.config.json", "{nope", "stryker.config.json:"],
	])(
		"fails open on a host %s that will not read, with one stderr line",
		(own, text, detail) => {
			write(own, text);
			landHostConfig();
			changeLine2();
			const r = commit([MONEY]);
			expect(r.status).toBe(0);
			const lines = r.stderr
				.split("\n")
				.filter((l) => l.includes("NOT checked"));
			expect(lines).toHaveLength(1);
			expect(lines[0]).toContain("could not read the host's Stryker config");
			expect(lines[0]).toContain(detail);
		},
	);

	it("runs over HEAD plus the commit's changes in a throwaway worktree, never the shared tree", () => {
		changeLine2();
		git("add", MONEY);
		write(
			MONEY,
			`${fs.readFileSync(path.join(repo, MONEY), "utf8")}// unsaved\n`,
		);
		report([]);
		expect(commit([]).status).toBe(0);
		const [run] = readRuns();
		expect(run.cwd).not.toBe(fs.realpathSync(repo));
		expect(run.money).toBe(SEED.replace("amount > 100", "amount >= 100"));
	});
});
