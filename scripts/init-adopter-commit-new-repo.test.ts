// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	COMMIT_BUDGET_MS,
	commitThroughHooks,
	initProgram,
	repo,
	SKELETON_PATHS,
} from "./init-adopter-fixture.ts";
import { isCutOver } from "./lib/cutover.js";
import { HAS_GITLEAKS } from "./lib/gitleaks-testkit.ts";

describe("a new repo (#2412)", () => {
	it.skipIf(!HAS_GITLEAKS)(
		"is cut over from the start, hands its sessions the queue rule, and lands its skeleton commit green",
		() => {
			const { dir, git } = repo();
			expect(
				initProgram(dir, "--founder", "A Founder", "--no-tracker").status,
			).toBe(0);
			expect(
				JSON.parse(
					fs.readFileSync(path.join(dir, ".claude/workflow-core.json"), "utf8"),
				).modules ?? [],
			).toEqual([]);
			expect(
				fs.readFileSync(path.join(dir, ".claude/workflow-core.md"), "utf8"),
			).toContain("A push to your session's queue ref is your own act");
			expect(isCutOver(dir)).toBe(true);
			const { WFC_MODULES: _suite, ...env } = process.env;
			const r = commitThroughHooks(
				dir,
				"Start the repo: the workflow-core skeleton",
				SKELETON_PATHS,
				env,
			);
			expect(`${r.stdout}\n${r.stderr}`).not.toMatch(/^(FAIL|BROKEN):/m);
			expect(r.status, r.stderr).toBe(0);
			expect(git("status", "--porcelain", "--", ...SKELETON_PATHS)).toBe("");
		},
		COMMIT_BUDGET_MS,
	);
});
