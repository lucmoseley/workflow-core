// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	anchoredTwoGuards,
	buildEnv,
	dirtyGuard,
	reviewBranch,
	shortSha,
	staleAtHead,
	writeFile,
} from "./lib/guard-registry-stale-testkit.ts";
import { ANCHORS, reviewIn } from "./lib/guard-registry-testkit.ts";

describe("stale prose — has the guard moved since anyone confirmed the sentence", () => {
	describe("a row already stale at HEAD (#4756)", () => {
		it("owes no re-read for a row HEAD moved only through a library (#8136)", () => {
			const repo = anchoredTwoGuards({ oneDigest: false });
			writeFile(repo.root, "scripts/lib/deny.sh", "deny() { exit 3; }\n");
			repo.git("commit", "-qam", "change the library unread");
			expect(reviewBranch(repo.root)).not.toContain("Already stale at HEAD");
		});

		it("names the row, the inputs changed since its anchor was written, and the way out", () => {
			const { root, git } = staleAtHead();
			const out = reviewBranch(root);
			const at = shortSha(git, "HEAD~1");
			expect(out).toContain(
				`Already stale at HEAD — re-anchoring this row also asserts a re-read of what changed under it before this commit (#4756):\n  scripts/guard-branch.sh — anchored at ${at}; changed since: scripts/lib/deny.sh\n    git diff ${at} HEAD -- scripts/lib/deny.sh\nRead each against the rules printed for its row, or leave the row stale: restore its HEAD anchor in ${ANCHORS} before committing.`,
			);
			expect(out).not.toContain("  scripts/guard-amend.sh —");
		});

		it("names nothing where only this commit's change moved the row", () => {
			const { root, git } = staleAtHead();
			reviewIn(root, ["scripts/guard-branch.sh"], buildEnv([]));
			git("commit", "-qam", "re-anchor");
			dirtyGuard(root, "guard-amend.sh");
			const out = reviewIn(
				root,
				["scripts/guard-amend.sh", "--own", "scripts/guard-amend.sh"],
				buildEnv([]),
			);
			expect(out).toContain("anchored scripts/guard-amend.sh @");
			expect(out).not.toContain("Already stale at HEAD");
		});
	});
});
