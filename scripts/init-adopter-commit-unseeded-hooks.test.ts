// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
	COMMIT_BUDGET_MS,
	commitThroughHooks,
	upgradeAfterInit,
} from "./init-adopter-fixture.ts";
import { HAS_GITLEAKS } from "./lib/gitleaks-testkit.ts";
import {
	changedPaths,
	UPGRADE_MESSAGE,
	unseededAdopter,
} from "./lib/init-adopter-unseeded-testkit.ts";

describe("an unseeded adopter's first commit after upgrade (#1671)", () => {
	it.skipIf(!HAS_GITLEAKS)(
		"lands the whole change set through the husky stack (#8106)",
		() => {
			const { dir, git } = unseededAdopter();
			upgradeAfterInit(dir);
			const commit = commitThroughHooks(
				dir,
				UPGRADE_MESSAGE,
				changedPaths(git),
			);
			expect(`${commit.stdout}\n${commit.stderr}`).not.toMatch(
				/^(FAIL|BROKEN):/m,
			);
			expect(commit.status).toBe(0);
		},
		COMMIT_BUDGET_MS,
	);
});
