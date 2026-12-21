// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	AGAINST_SPEC,
	buildChecker,
	buildFaultsRepo,
	dir,
	gate,
	registerScratchDir,
	run,
} from "./check-testkit.ts";
import { runInProcess } from "./run-in-process.js";

registerScratchDir();

describe("--against <rev>", () => {
	describe("a merge in flight (#4582)", () => {
		const merging = (head: string, landed: string) => {
			const { root, git } = buildFaultsRepo(head);
			git("branch", "-M", "main");
			git("checkout", "-q", "-b", "topic");
			fs.writeFileSync(path.join(root, "other.txt"), "x\n");
			git("add", "--", "other.txt");
			git("commit", "-qm", "topic");
			git("checkout", "-q", "main");
			fs.writeFileSync(path.join(root, "faults.txt"), landed);
			git("commit", "-qam", "main");
			git("checkout", "-q", "topic");
			const mainSha = git("rev-parse", "main").stdout.trim();
			const judge = (env: Record<string, string> = {}) => {
				const r = runInProcess(
					path.join(root, "fixture-check.js"),
					["--against", "HEAD"],
					{ cwd: root, env: { ...process.env, GITHUB_ACTIONS: "", ...env } },
				);
				return { status: r.status, out: `${r.stdout}${r.stderr}` };
			};
			return { root, git, mainSha, judge };
		};

		it("passes a merge of main whose every fault main already carries", () => {
			const { git, mainSha, judge } = merging("a\n", "a\nb\n");
			git("merge", "--no-ff", "--no-commit", "main");
			const r = judge();
			expect(r.status).toBe(0);
			expect(r.out).toContain(`already in HEAD or ${mainSha}`);
		});

		it("refuses a fault neither parent carries, naming both", () => {
			const { root, git, mainSha, judge } = merging("a\n", "a\nb\n");
			git("merge", "--no-ff", "--no-commit", "main");
			fs.writeFileSync(path.join(root, "faults.txt"), "a\nb\nc\n");
			git("add", "--", "faults.txt");
			const r = judge();
			expect(r.status).toBe(1);
			expect(r.out).toContain(`are NOT in HEAD or ${mainSha}`);
			expect(r.out).toContain("findings: c");
			expect(r.out).not.toContain("findings: b");
		});

		it("judges against HEAD alone a merged-in head on no landed ref, refusing what it brings", () => {
			const { root, git, judge } = merging("a\n", "a\n");
			fs.writeFileSync(path.join(root, "faults.txt"), "a\nz\n");
			git("commit", "-qam", "topic brings z");
			git("checkout", "-q", "main");
			git("merge", "--no-ff", "--no-commit", "topic");
			const r = judge();
			expect(r.status).toBe(1);
			expect(r.out).toContain("findings: z");
			expect(r.out).toContain("it is on no landed ref");
		});

		it("reads the merged-in head from GITHEAD_<sha> where MERGE_HEAD is not yet written", () => {
			const { root, git, mainSha, judge } = merging("a\n", "a\nb\n");
			fs.writeFileSync(path.join(root, "faults.txt"), "a\nb\n");
			git("add", "--", "faults.txt");
			expect(judge().status).toBe(1);
			const r = judge({ [`GITHEAD_${mainSha}`]: "main" });
			expect(r.status).toBe(0);
			expect(r.out).toContain(`already in HEAD or ${mainSha}`);
		});

		it("fails closed where a merged-in head names no commit", () => {
			const { root, git, judge } = merging("a\n", "a\nb\n");
			fs.writeFileSync(path.join(root, "faults.txt"), "a\nb\n");
			git("add", "--", "faults.txt");
			const gone = "f".repeat(40);
			const r = judge({ [`GITHEAD_${gone}`]: "gone" });
			expect(r.status).toBe(2);
			expect(r.out).toContain(`resolving the merged-in ${gone}`);
		});
	});

	describe("--index (#3687)", () => {
		const index = (head: string, staged: string, worktree?: string) =>
			gate(head, staged, { worktree, args: ["--index"] });

		it("refuses a staged fault HEAD already carries, which --against would pass", () => {
			const r = index("a\n", "a\n");
			expect(r.status).toBe(1);
			expect(r.out).toContain("FAIL: 1 faults");
		});

		it("judges the staged bytes, never the working tree", () => {
			expect(index("", "", "b\n").status).toBe(0);
			const r = index("", "b\n", "");
			expect(r.status).toBe(1);
			expect(r.out).toContain("FAIL: 1 faults");
		});

		it("re-execs over a materialised tree, streaming the checker's own report", () => {
			const r = index("", "");
			expect(r.status).toBe(0);
			expect(r.roots).toHaveLength(1);
			expect(r.roots[0]).not.toBe(r.root);
			expect(r.out).toContain("THE-CHECKER'S-OWN-REPORT");
		});

		it("carries the index side's findings into its --json envelope", () => {
			const r = gate("", "a\n", { args: ["--index", "--json"] });
			expect(r.status).toBe(1);
			const envelope = JSON.parse(r.stdout);
			expect(envelope.count).toBe(1);
			expect(envelope.findings).toMatchObject([{ tag: "F", message: "a" }]);
		});

		it("judges the private index a pathspec commit hands its hooks", () => {
			const { root, git } = buildFaultsRepo("");
			fs.writeFileSync(path.join(root, "faults.txt"), "b\n");
			git("add", "--", "faults.txt");
			const r = runInProcess(path.join(root, "fixture-check.js"), ["--index"], {
				cwd: root,
				env: {
					...process.env,
					GITHUB_ACTIONS: "",
					GIT_INDEX_FILE: path.join(dir, "alt-index"),
				},
			});
			expect(r.status).toBe(0);
		});

		it("carries a BROKEN index side, naming the checker's reason", () => {
			const { root, git } = buildFaultsRepo("");
			fs.writeFileSync(path.join(root, "broken.txt"), "");
			git("add", "--", "broken.txt");
			const r = runInProcess(path.join(root, "fixture-check.js"), ["--index"], {
				cwd: root,
				env: { ...process.env, GITHUB_ACTIONS: "" },
			});
			expect(r.status).toBe(2);
			expect(`${r.stdout}${r.stderr}`).toContain("BROKEN: apparatus gone.");
		});

		it("caps the index side's findings under --warn", () => {
			const r = gate("", "a\n", { args: ["--index", "--warn"] });
			expect(r.status).toBe(0);
			expect(r.out).toContain("WARN: 1 faults");
		});

		it("refuses --index on a checker that declares no materialisation", () => {
			const r = run(buildChecker("return {};"), ["--index"]);
			expect(r.status).toBe(2);
			expect(r.out).toContain("takes no --index");
		});

		it("refuses --index together with --root or --against", () => {
			const c = buildChecker("return {};", AGAINST_SPEC);
			for (const [extra, says] of [
				[["--root", dir], "cannot be combined with --root"],
				[["--against", "HEAD"], "--index judges the index alone"],
			] as const) {
				const r = run(c, ["--index", ...extra]);
				expect(r.status).toBe(2);
				expect(r.out).toContain(says);
			}
		});

		it("runs the spec's refuse() before reading the index", () => {
			const c = buildChecker(
				"return {};",
				`against: { profile: "guard-test-isolation", materialise: "tree", refuse: (ctx) => ctx.usageError("NOT-WITH-THIS") },`,
			);
			const r = run(c, ["--index"]);
			expect(r.status).toBe(2);
			expect(r.out).toContain("NOT-WITH-THIS");
		});
	});
});
