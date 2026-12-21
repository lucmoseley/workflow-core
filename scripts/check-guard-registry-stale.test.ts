// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	committedRepo,
	GUARD_FIXTURE,
	guardRepo,
	mint,
} from "./lib/guard-registry-stale-testkit.ts";
import {
	ANCHORS,
	readAnchors,
	reviewEnv,
	reviewIn,
	run,
} from "./lib/guard-registry-testkit.ts";
import { keptSpawn } from "./lib/kept-spawn.js";
import { runInProcess } from "./lib/run-in-process.js";

describe("stale prose — has the guard moved since anyone confirmed the sentence", () => {
	it("warns that a guard nobody has confirmed the prose against is unanchored, naming the guard", () => {
		const r = run(guardRepo());
		expect(r.code).toBe(0);
		expect(r.json.warnings.map((w) => w.kind)).toEqual(["UNANCHORED"]);
		expect(r.json.warnings[0].guard).toBe("scripts/guard-branch.sh");
	});

	it("--review clears the warning and records the guard's digest", () => {
		const root = guardRepo();
		const out = reviewIn(root);
		expect(out).toContain("anchored scripts/guard-branch.sh");
		expect(out).toContain("describes: CLAUDE.md");
		expect(Object.keys(readAnchors(root))).toEqual(["scripts/guard-branch.sh"]);
		expect(run(root).json.warnings).toEqual([]);
	});

	it("--review inside a linked worktree hashes and writes that worktree, not CLAUDE_PROJECT_DIR's tree (#3386)", () => {
		const shared = committedRepo(GUARD_FIXTURE);
		const git = (...args: string[]) =>
			execFileSync("git", args, { cwd: shared, encoding: "utf8" });
		const tree = mint("wt-");
		git("worktree", "add", "-q", "--detach", tree);
		fs.writeFileSync(
			path.join(shared, "scripts", "guard-branch.sh"),
			"#!/bin/sh\nexit 1\n",
		);
		const r = runInProcess(
			path.join(tree, "scripts", "check-guard-registry.js"),
			["--review", "scripts/guard-branch.sh"],
			{ cwd: tree, env: reviewEnv(shared, { WFC_ANCHOR_LOCKS: "[]" }) },
		);
		expect(r.status).toBe(0);
		expect(r.stdout).toContain("anchored scripts/guard-branch.sh");
		expect(fs.existsSync(path.join(shared, ANCHORS))).toBe(false);
		reviewIn(shared);
		const neighbourAnchors = readAnchors(shared);
		git("checkout", "--", "scripts/guard-branch.sh");
		reviewIn(shared);
		expect(readAnchors(tree)).toEqual(readAnchors(shared));
		expect(readAnchors(tree)).not.toEqual(neighbourAnchors);
	});

	describe("a non-git export nested in the checkout (#3450)", () => {
		function nestedExport() {
			const shared = committedRepo({
				...GUARD_FIXTURE,
				files: { ...GUARD_FIXTURE.files, ".gitignore": ".claude/tmp/\n" },
			});
			const exportDir = path.join(shared, ".claude", "tmp", "export");
			fs.mkdirSync(exportDir, { recursive: true });
			const tar = path.join(shared, ".claude", "tmp", "head.tar");
			execFileSync("git", ["archive", "-o", tar, "HEAD"], { cwd: shared });
			execFileSync("tar", ["-xf", tar, "-C", exportDir]);
			return { shared, exportDir };
		}

		it.each([["--review"], ["--against", "HEAD"]])(
			"refuses %s, naming the checkout it would read",
			(...args) => {
				const { shared, exportDir } = nestedExport();
				const r = runInProcess(
					path.join(exportDir, "scripts", "check-guard-registry.js"),
					args,
					{
						cwd: exportDir,
						env: reviewEnv(shared, { WFC_ANCHOR_LOCKS: "[]" }),
					},
				);
				expect(r.status).toBe(2);
				const out = `${r.stdout}${r.stderr}`;
				expect(out).toContain(
					`a copy nested in ${fs.realpathSync(shared)} with no repository of its own`,
				);
				expect(out).toContain("git worktree add --detach <dir> HEAD");
				expect(fs.existsSync(path.join(shared, ANCHORS))).toBe(false);
				expect(fs.existsSync(path.join(exportDir, ANCHORS))).toBe(false);
			},
		);

		it("reads the export under --root, unfiltered by the checkout's ignore rules", () => {
			const { exportDir } = nestedExport();
			const r = run(exportDir, ["--root", exportDir], { cwd: exportDir });
			expect(r.code).toBe(0);
			expect(r.report).toContain("1 guard-registry region(s)");
			expect(r.report).toContain("Gitignore filter: not run");
		});
	});

	it("prints a report longer than the pipe buffer whole, summary included (#1444)", () => {
		const root = guardRepo();
		const missing = Array.from(
			{ length: 1500 },
			(_, i) => `scripts/guard-never-written-${String(i).padStart(4, "0")}.sh`,
		);
		const r = keptSpawn("fd").spawnSync(
			process.execPath,
			[
				path.join(root, "scripts", "check-guard-registry.js"),
				"--review",
				...missing,
			],
			{
				cwd: root,
				encoding: "utf8",
				env: reviewEnv(root, { WFC_ANCHOR_LOCKS: "[]" }),
			},
		);
		expect(r.status).toBe(0);
		expect(r.stdout.length).toBeGreaterThan(64 * 1024);
		expect(r.stdout).toContain(
			"skipped scripts/guard-never-written-1499.sh — file does not exist",
		);
		expect(r.stdout.trimEnd()).toMatch(
			/0 path\(s\) re-anchored in [^\n]*\. Re-anchoring asserts everything printed as anchored above was re-read against the file\.$/,
		);
	});
});
