// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	anchoredTwoGuards,
	buildEnv,
	readAnchorsAt,
	reviewBranch,
	SELF,
	shortSha,
	staleAtHead,
	writeFile,
} from "./lib/guard-registry-stale-testkit.ts";
import {
	ANCHORS,
	dropOwnDigests,
	ownLocks,
	readAnchors,
	reviewIn,
} from "./lib/guard-registry-testkit.ts";

describe("stale prose — has the guard moved since anyone confirmed the sentence", () => {
	describe("a row already stale at HEAD (#4756)", () => {
		it("names nothing for a row fresh at HEAD whose closure this commit grows over a file changed since", () => {
			const { root, git } = anchoredTwoGuards();
			writeFile(root, "scripts/lib/other.sh", "other() { :; }\n");
			git("add", "scripts/lib/other.sh");
			git("commit", "-qm", "a library no guard sources yet");
			writeFile(
				root,
				"scripts/guard-amend.sh",
				'#!/bin/sh\nsource "$(dirname "$0")/lib/other.sh"\nexit 2\n',
			);
			const out = reviewIn(
				root,
				["scripts/guard-amend.sh", "--own", "scripts/guard-amend.sh"],
				buildEnv([]),
			);
			expect(out).toContain("anchored scripts/guard-amend.sh @");
			expect(out).not.toContain("Already stale at HEAD");
		});

		it("names a row whose anchor was written stale, saying no input changed since", () => {
			const { root, git } = anchoredTwoGuards();
			writeFile(root, "scripts/lib/deny.sh", "deny() { exit 3; }\n");
			reviewIn(
				root,
				["scripts/guard-branch.sh"],
				buildEnv(ownLocks(root, SELF)),
			);
			dropOwnDigests(root);
			git("commit", "-qm", "anchor from unstaged bytes", "--", ANCHORS);
			git("checkout", "--", "scripts/lib/deny.sh");
			const out = reviewBranch(root);
			expect(out).toContain(
				`  scripts/guard-branch.sh — HEAD's anchor ${readAnchorsAt(git, "HEAD")["scripts/guard-branch.sh"]}, written at ${shortSha(git, "HEAD")}, was already stale there: no input changed since, so what made it stale is not named.`,
			);
		});

		it("takes no reformat of the anchors file for the row's writer", () => {
			const { root, git } = staleAtHead();
			const at = shortSha(git, "HEAD~1");
			writeFile(
				root,
				ANCHORS,
				`${JSON.stringify(readAnchors(root), null, 2)}\n`,
			);
			git("commit", "-qam", "reformat the anchors file");
			const out = reviewBranch(root);
			expect(out).toContain(
				`  scripts/guard-branch.sh — anchored at ${at}; changed since: scripts/lib/deny.sh`,
			);
		});
	});
});
