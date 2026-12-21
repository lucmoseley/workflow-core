// @vitest-environment node
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import {
	COMMIT_BUDGET_MS,
	CORE,
	commitThroughHooks,
	initialised,
	initProgram,
	repo,
	SKELETON_PATHS,
} from "./init-adopter-fixture.ts";
import { HAS_GITLEAKS } from "./lib/gitleaks-testkit.ts";

describe("the skeleton's first commit", () => {
	it.skipIf(!HAS_GITLEAKS)(
		"lands green through the full husky stack with no modules",
		() => {
			const { dir } = initialised();
			// #3296
			const r = commitThroughHooks(
				dir,
				"Start the repo: the workflow-core skeleton",
				SKELETON_PATHS,
				{ ...process.env, CLAUDE_PROJECT_DIR: CORE },
			);
			expect(`${r.stdout}\n${r.stderr}`).not.toMatch(/^(FAIL|BROKEN):/m);
			expect(r.status).toBe(0);
			expect(
				execFileSync("git", ["ls-files", ".gitignore"], {
					cwd: dir,
					encoding: "utf8",
				}),
			).toBe(".gitignore\n");
		},
		COMMIT_BUDGET_MS,
	);

	it.skipIf(!HAS_GITLEAKS)(
		"lands green with the roadmap module on",
		() => {
			const { dir } = repo();
			expect(
				initProgram(
					dir,
					"--founder",
					"A Founder",
					"--modules",
					"roadmap",
					"--category",
					"core=Core",
					"--no-tracker",
				).status,
			).toBe(0);
			const r = commitThroughHooks(
				dir,
				"Start the repo: skeleton with the roadmap",
			);
			expect(`${r.stdout}\n${r.stderr}`).not.toMatch(/^(FAIL|BROKEN):/m);
			expect(r.status).toBe(0);
		},
		COMMIT_BUDGET_MS,
	);
});
