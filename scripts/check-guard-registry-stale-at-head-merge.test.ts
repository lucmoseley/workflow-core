// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	anchoredTwoGuards,
	buildEnv,
	reviewBranch,
	shortSha,
	writeFile,
} from "./lib/guard-registry-stale-testkit.ts";
import {
	ANCHORS,
	dropOwnDigests,
	reviewIn,
} from "./lib/guard-registry-testkit.ts";

describe("stale prose — has the guard moved since anyone confirmed the sentence", () => {
	describe("a row already stale at HEAD (#4756)", () => {
		it("takes a merge that carried the row for its writer (#4514)", () => {
			const { root, git } = anchoredTwoGuards();
			git("checkout", "-qb", "side");
			writeFile(root, "scripts/lib/deny.sh", "deny() { exit 3; }\n");
			git("commit", "-qam", "side changes the library");
			git("checkout", "-q", "-");
			git("merge", "-q", "--no-ff", "--no-commit", "side");
			reviewIn(root, ["scripts/guard-branch.sh"], buildEnv([]));
			dropOwnDigests(root);
			git("add", ANCHORS);
			git("commit", "-qm", "merge, re-anchored");
			const merge = shortSha(git, "HEAD");
			writeFile(root, "scripts/lib/deny.sh", "deny() { exit 4; }\n");
			git("commit", "-qam", "change the library unread");
			const out = reviewBranch(root);
			expect(out).toContain(
				`  scripts/guard-branch.sh — anchored at ${merge}; changed since: scripts/lib/deny.sh`,
			);
		});
	});
});
