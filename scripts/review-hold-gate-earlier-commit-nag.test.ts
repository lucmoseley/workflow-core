// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
	afterEarlierCommit,
	commit,
	expectStopClear,
	git,
	holdRepoPerCase,
	mark,
	markWith,
	PRICE,
	pushWarn,
	stopNag,
	treeOf,
} from "./lib/review-hold-gate-testkit.ts";

holdRepoPerCase();

describe("review-hold-gate.js — the marker's other readers", () => {
	describe("a staged-review marker, after an earlier commit", () => {
		it("passes the Stop nag and the push warning where base= is the start point a review covering the earlier commit used", () => {
			markWith(afterEarlierCommit("this session"), `lib/earlier.ts, ${PRICE}`);
			expect(commit([PRICE]).status).toBe(0);
			expectStopClear();
			expect(pushWarn()).not.toContain("no code review covers");
		});

		it("leaves the Stop nag owed where base= is HEAD, the earlier commit is a neighbour's and the marker has no paths=", () => {
			afterEarlierCommit("a neighbour");
			mark({ tier: "escalated", areas: "money", tree: treeOf(["--", PRICE]) });
			const reason = stopNag();
			expect(reason).toContain(
				"its base= is ahead of this session's start point and it has no paths= line",
			);
			expect(reason).toContain("Run the code-review skill");
		});

		it("names the rejection to a session the Stop nag already fired on at the escalated tier (#1772)", () => {
			afterEarlierCommit("this session");
			expect(stopNag()).toContain("`escalated` review tier is owed");
			markWith(git("rev-parse", "HEAD"));
			expect(commit([PRICE]).status).toBe(0);
			const reason = stopNag();
			expect(reason).toContain("ahead of this session's start point");
			expect(reason).toContain("Run the code-review skill");
			expect(stopNag()).toBe("");
		});
	});
});
