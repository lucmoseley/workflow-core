// @vitest-environment node
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	changeLine2,
	commit,
	commitArgs,
	commitCount,
	env,
	expectHeld,
	expectLanded,
	git,
	INSTALL,
	linkedTree,
	MONEY,
	mutationHoldFixture,
	readRuns,
	repo,
	report,
	SEED,
	stubDir,
	write,
} from "./lib/mutation-hold-testkit.ts";
import { ROOT } from "./lib/precommit-gate-testkit.ts";
import { closeCodeOf } from "./lib/process-fixture.ts";
import { runInProcess } from "./lib/run-in-process.js";

mutationHoldFixture();

describe("mutation-hold-gate.js — the shared cache", () => {
	const cache = () => path.join(repo, ".git", "wfc-mutation-incremental.json");
	const readLeftovers = () =>
		fs
			.readdirSync(path.join(repo, ".git"))
			.filter((f) => f.startsWith("wfc-mutation-incremental.json."));

	it("runs cold with no cache, and leaves one for the next run", () => {
		changeLine2();
		report([]);
		expectLanded(commit([MONEY]));
		expect(readRuns()[0].seeded).toBeNull();
		expect(JSON.parse(fs.readFileSync(cache(), "utf8"))).toHaveProperty("by");
	});

	it("seeds the run from the cache and renames the run's back, on a refusal too", () => {
		fs.writeFileSync(cache(), '{"old":true}');
		fs.writeFileSync(path.join(stubDir, "incremental.json"), '{"new":true}');
		changeLine2();
		report([{ line: 2, status: "Survived" }]);
		expectHeld(commit([MONEY]));
		expect(readRuns()[0].seeded).toBe('{"old":true}');
		expect(fs.readFileSync(cache(), "utf8")).toBe('{"new":true}');
		expect(readLeftovers()).toEqual([]);
	});

	it("leaves the cache untouched where the run left its copy as seeded, as a red initial run does", () => {
		fs.writeFileSync(cache(), '{"old":true}');
		const before = fs.statSync(cache()).ino;
		fs.writeFileSync(path.join(stubDir, "red"), "");
		changeLine2();
		expectHeld(commit([MONEY]));
		expect(fs.statSync(cache()).ino).toBe(before);
	});

	it("shares one cache with a linked worktree", () => {
		fs.writeFileSync(cache(), '{"old":true}');
		fs.writeFileSync(path.join(stubDir, "incremental.json"), '{"new":true}');
		const linked = linkedTree("side");
		report([]);
		expect(commit([MONEY], { cwd: linked }).status).toBe(0);
		expect(readRuns()[0].seeded).toBe('{"old":true}');
		expect(fs.readFileSync(cache(), "utf8")).toBe('{"new":true}');
	});

	it("keeps the cache where the run's own will not parse", () => {
		fs.writeFileSync(cache(), '{"old":true}');
		fs.writeFileSync(path.join(stubDir, "incremental.json"), '{"half');
		changeLine2();
		report([]);
		const r = commit([MONEY]);
		expectLanded(r);
		expect(r.stderr).toContain("kept its cache");
		expect(fs.readFileSync(cache(), "utf8")).toBe('{"old":true}');
		expect(readLeftovers()).toEqual([]);
	});

	it("leaves one whole cache, the last writer's, when two runs write it at once", async () => {
		fs.writeFileSync(path.join(stubDir, "pair"), "");
		report([]);
		const trees = ["a", "b"].map(linkedTree);
		const codes = await Promise.all(
			trees.map((cwd) =>
				closeCodeOf(
					spawn("git", commitArgs([MONEY]), {
						cwd,
						env: env(),
						stdio: "ignore",
					}),
				),
			),
		);
		expect(codes).toEqual([0, 0]);
		expect(
			fs.readdirSync(stubDir).filter((f) => f.startsWith("met-")),
		).toHaveLength(2);
		const left = JSON.parse(fs.readFileSync(cache(), "utf8"));
		expect([1 << 20, 8]).toContain(left.pad.length);
		expect(readLeftovers()).toEqual([]);
	});
});

describe("mutation-hold-gate.js — seeding the cache (#1912)", () => {
	const gateScript = path.join(ROOT, "scripts/mutation-hold-gate.js");
	const cache = () => path.join(repo, ".git", "wfc-mutation-incremental.json");
	const seed = () =>
		runInProcess(gateScript, ["--seed"], { cwd: repo, env: env() });

	beforeEach(() => {
		write("lib/money.test.js", "test\n");
		write(
			".claude/workflow-core.json",
			JSON.stringify({
				modules: [],
				sensitivePaths: [
					{
						name: "money",
						description: "what a guest pays",
						globs: ["lib/**"],
					},
				],
			}),
		);
		git("add", "-A");
		git("commit", "-qm", "test file, module not yet on");
	});

	it("runs Stryker over each whole file HEAD declares and the hold would mutate, before the module is on, and caches the results", () => {
		const commits = commitCount();
		report([{ line: 2, status: "Survived" }]);
		const r = seed();
		expect(r.status).toBe(0);
		expect(r.stderr).toContain("lib/money.test.js, lib/rates.json");
		expect(r.stderr).toContain("cached 1 mutant result(s)");
		expect(readRuns()).toHaveLength(1);
		expect(readRuns()[0].config).toMatchObject({
			mutate: [MONEY],
			incremental: true,
			concurrency: 2,
		});
		expect(JSON.parse(fs.readFileSync(cache(), "utf8"))).toHaveProperty("by");
		expect(commitCount()).toBe(commits);
	});

	it("seeds HEAD in a throwaway worktree, never an uncommitted edit, staged or not", () => {
		changeLine2();
		git("add", MONEY);
		expect(seed().status).toBe(0);
		expect(readRuns()[0].money).toBe(SEED);
		expect(readRuns()[0].cwd).not.toBe(fs.realpathSync(repo));
	});

	it("seeds nothing, with the install line, where Stryker is missing", () => {
		fs.rmSync(path.join(repo, "node_modules", "@stryker-mutator"), {
			recursive: true,
		});
		const r = seed();
		expect(r.status).toBe(1);
		expect(r.stderr).toContain(INSTALL);
		expect(r.stderr).toContain("nothing was seeded");
		expect(readRuns()).toEqual([]);
	});

	it("seeds nothing where no declared file is code the hold would mutate", () => {
		git("rm", "-q", MONEY);
		git("commit", "-qm", "no code left");
		const r = seed();
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("nothing was seeded");
		expect(readRuns()).toEqual([]);
	});

	it("seeds nothing on a red initial run, leaving no cache", () => {
		fs.writeFileSync(path.join(stubDir, "red"), "");
		const r = seed();
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("RED at HEAD");
		expect(r.stderr).toContain("seed again");
		expect(r.stderr).not.toContain("commit again");
		expect(fs.existsSync(cache())).toBe(false);
	});

	it("speaks as seed, never the hook, where its cache will not read or write back (#2250)", () => {
		fs.mkdirSync(cache());
		report([{ line: 2, status: "Survived" }]);
		const r = seed();
		expect(r.stderr).toContain(
			"seed: the mutation hold could not read its cache",
		);
		expect(r.stderr).toContain("seed: the mutation hold kept its cache");
		expect(r.stderr).not.toContain("pre-commit:");
	});

	it("prints a fault of no gate's own as 'failed', so nothing was seeded (#2250)", () => {
		const real = fs.writeFileSync;
		const spy = vi
			.spyOn(fs, "writeFileSync")
			.mockImplementation((p, ...rest) => {
				if (String(p).includes("stryker.wfc-hold.mjs"))
					throw new TypeError("planted");
				return real(p, ...rest);
			});
		try {
			const r = seed();
			expect(r.status).toBe(1);
			expect(r.stderr).toContain(
				"seed: the mutation hold failed (planted), so nothing was seeded.",
			);
		} finally {
			spy.mockRestore();
		}
	});

	it("refuses --seed beside another mode", () => {
		const r = runInProcess(gateScript, ["--seed", "--due"], {
			cwd: repo,
			env: env(),
		});
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("--due and --seed are one or the other");
	});
});
