// @vitest-environment node

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	buildChecker,
	buildFaultsRepo,
	dir,
	gate,
	registerScratchDir,
	run,
} from "./check-testkit.ts";
import { keptSpawn } from "./kept-spawn.js";
import { runInProcess } from "./run-in-process.js";

registerScratchDir();

describe("--against <rev>", () => {
	it("refuses a commit that ADDS a fault, naming it", () => {
		const r = gate("a\n", "a\nb\n");
		expect(r.status).toBe(1);
		expect(r.out).toContain("are NOT in HEAD");
		expect(r.out).toContain("findings: b");
		expect(r.out).not.toContain("findings: a");
	});

	it("passes a commit that INHERITS every fault, saying so", () => {
		const r = gate("a\n", "a\n");
		expect(r.status).toBe(0);
		expect(r.out).toContain("already in HEAD");
		expect(r.out).toContain("scheduled sweeps");
	});

	it("judges the INDEX, never the working tree a neighbour is editing", () => {
		const r = gate("a\n", "a\n", { worktree: "a\nb\n" });
		expect(r.status).toBe(0);
		expect(r.out).not.toContain("findings: b");
	});

	it("honours GIT_INDEX_FILE, which `git commit -- <paths>` sets for its hooks", () => {
		const { root, git } = buildFaultsRepo("a\n");
		fs.writeFileSync(path.join(root, "faults.txt"), "a\nb\n");
		const alt = path.join(dir, "alt-index");
		git("add", "--", "faults.txt");
		spawnSync("git", ["write-tree"], { cwd: root, encoding: "utf8" });
		const r = runInProcess(
			path.join(root, "fixture-check.js"),
			["--against", "HEAD"],
			{
				cwd: root,
				env: { ...process.env, GITHUB_ACTIONS: "", GIT_INDEX_FILE: alt },
			},
		);
		expect(r.status).toBe(0);
		expect(`${r.stdout}${r.stderr}`).not.toContain("findings: b");
	});

	it("reads the baseline only when the index has something to attribute", () => {
		const clean = gate("", "");
		expect(clean.status).toBe(0);
		expect(clean.roots).toHaveLength(1);

		const dirty = gate("a\n", "a\n");
		expect(dirty.roots).toHaveLength(2);
	});

	it("re-execs itself against materialised trees, never the live directory", () => {
		const r = gate("a\n", "a\n");
		for (const root of r.roots) expect(root).not.toBe(r.root);
		expect(fs.existsSync(r.roots[0])).toBe(false);
	});

	it("streams the checker's own report past, which is all a session reads", () => {
		expect(gate("", "").out).toContain("THE-CHECKER'S-OWN-REPORT");
	});

	it("fails closed on an unresolvable rev even when the index is clean", () => {
		const r = gate("", "", { args: ["--against", "no-such-rev"] });
		expect(r.status).toBe(2);
		expect(r.out).not.toContain("OK:");
	});

	it("passes an index side that SKIPs, rather than refusing the commit", () => {
		const c = buildChecker(
			`ctx.skip("the corpus is absent.");`,
			`
  against: { profile: "guard-test-isolation", materialise: "tree" },`,
		);
		const { root, git } = buildFaultsRepo("");
		fs.copyFileSync(c, path.join(root, "skip-check.js"));
		git("add", "--", "skip-check.js");
		git("commit", "-qm", "add");
		const r = runInProcess(
			path.join(root, "skip-check.js"),
			["--against", "HEAD"],
			{
				cwd: root,
				env: { ...process.env, GITHUB_ACTIONS: "" },
			},
		);
		expect(r.status).toBe(0);
		expect(`${r.stdout}${r.stderr}`).toContain("the corpus is absent.");
	});

	it("fails closed when the rev cannot be resolved", () => {
		const r = gate("a\n", "a\n", { args: ["--against", "no-such-rev"] });
		expect(r.status).toBe(2);
		expect(r.out).not.toContain("already in");
	});

	it("fails closed when the BASELINE side is BROKEN, which cannot mean inherited", () => {
		const { root, git } = buildFaultsRepo("a\n");
		fs.writeFileSync(path.join(root, "broken.txt"), "x\n");
		git("add", "--", "broken.txt");
		git("commit", "-qm", "break HEAD");
		fs.rmSync(path.join(root, "broken.txt"));
		git("rm", "-q", "--cached", "broken.txt");
		const r = runInProcess(
			path.join(root, "fixture-check.js"),
			["--against", "HEAD"],
			{
				cwd: root,
				env: { ...process.env, GITHUB_ACTIONS: "" },
			},
		);
		expect(r.status).toBe(2);
		expect(`${r.stdout}${r.stderr}`).toContain("no readable HEAD baseline");
		expect(`${r.stdout}${r.stderr}`).not.toContain("already in HEAD");
	});

	it("fails closed when the index side is BROKEN, rather than reading it as inherited, naming the reason the checker gave", () => {
		const c = buildChecker(
			`ctx.broken("cannot read the corpus.");`,
			`
  against: { profile: "guard-test-isolation", materialise: "tree" },`,
		);
		const { root, git } = buildFaultsRepo("");
		fs.copyFileSync(c, path.join(root, "broken-check.js"));
		git("add", "--", "broken-check.js");
		git("commit", "-qm", "add");
		const r = runInProcess(
			path.join(root, "broken-check.js"),
			["--against", "HEAD"],
			{
				cwd: root,
				env: { ...process.env, GITHUB_ACTIONS: "" },
			},
		);
		expect(r.status).toBe(2);
		expect(`${r.stdout}${r.stderr}`).toContain("cannot read the corpus.");
	});

	it("refuses --against on a checker that does not direction-gate", () => {
		const c = buildChecker("return {};");
		const r = run(c, ["--against", "HEAD"]);
		expect(r.status).toBe(2);
		expect(r.out).toContain("does not direction-gate");
	});

	it("refuses --against together with --root, which answers the same question", () => {
		const c = buildChecker(
			"return {};",
			`
  against: { profile: "guard-test-isolation", materialise: "tree" },`,
		);
		const r = run(c, ["--against", "HEAD", "--root", dir]);
		expect(r.status).toBe(2);
		expect(r.out).toContain("cannot be combined with --root");
	});

	it("refuses --head with no --against, whose judged side it names (#3074)", () => {
		const c = buildChecker(
			"return {};",
			`
  against: { profile: "guard-test-isolation", materialise: "tree" },`,
		);
		const r = run(c, ["--head", "HEAD"]);
		expect(r.status).toBe(2);
		expect(r.out).toContain("--head names the judged side of --against");
	});

	it("refuses a profile lib/fault-profiles.js does not carry", () => {
		const c = buildChecker(
			"return {};",
			`
  against: { profile: "no-such-profile", materialise: "tree" },`,
		);
		const r = run(c, ["--against", "HEAD"]);
		expect(r.status).toBe(2);
		expect(r.out).toContain("no-such-profile");
	});

	it("refuses a materialisation the library does not have, naming it and the ones it does have", () => {
		const c = buildChecker(
			"return {};",
			`
  against: { profile: "guard-test-isolation", materialise: "photocopy" },`,
		);
		const r = run(c, ["--against", "HEAD"]);
		expect(r.status).toBe(2);
		expect(r.out).toContain("photocopy");
		expect(r.out).toContain("tree");
		expect(r.out).toContain("blobs");
	});

	it("lets a spec refuse a flag pair of its own, with its own message", () => {
		const c = buildChecker(
			"return {};",
			`
  flags: ["--review"],
  against: {
    profile: "guard-test-isolation",
    materialise: "tree",
    refuse: (ctx) => { if (ctx.has("--review")) ctx.usageError("no --review here."); },
  },`,
		);
		const r = run(c, ["--against", "HEAD", "--review"]);
		expect(r.status).toBe(2);
		expect(r.out).toContain("no --review here.");
	});

	it.each([["--against", "HEAD"], ["--index"]])(
		"ends a %s run on the result refuse() returns, its findings standing and neither side read",
		(...args) => {
			const c = buildChecker(
				`ctx.say("SIDE-READ"); return {};`,
				`
  against: {
    profile: "guard-test-isolation",
    materialise: "tree",
    refuse: (ctx) => { ctx.warn("ABSENT", "the tool is absent"); return { noun: "tool(s) absent" }; },
  },`,
			);
			const r = run(c, args);
			expect(r.status).toBe(0);
			expect(r.out).toContain("WARN: 1 tool(s) absent");
			expect(r.out).not.toContain("SIDE-READ");
		},
	);

	it("does not swallow the rev into ctx.args as a positional", () => {
		const c = buildChecker(
			`ctx.say("args=" + JSON.stringify(ctx.args)); return {};`,
		);
		const r = run(c, ["HEAD"]);
		expect(r.out).toContain('args=["HEAD"]');
		const bad = buildChecker(
			`ctx.say("args=" + JSON.stringify(ctx.args)); return {};`,
			`
  valueFlags: ["--root"], // declared so reread()'s own "--root <dir>" doesn't land in ctx.args and mask the assertion below
  against: { profile: "guard-test-isolation", materialise: "tree" },`,
		);
		const { root, git } = buildFaultsRepo("");
		fs.copyFileSync(bad, path.join(root, "against-check.js"));
		git("add", "--", "against-check.js");
		git("commit", "-qm", "add");
		const r2 = keptSpawn("fd").spawnSync(
			"node",
			[path.join(root, "against-check.js"), "--against", "HEAD"],
			{
				cwd: root,
				encoding: "utf8",
				env: { ...process.env, GITHUB_ACTIONS: "" },
			},
		);
		const out2 = `${r2.stdout ?? ""}${r2.stderr ?? ""}`;
		expect(r2.status).toBe(0);
		expect(out2).toContain("args=[]");
		expect(out2).not.toContain('"HEAD"');
	});
});
