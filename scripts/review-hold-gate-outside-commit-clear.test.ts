// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
	commit,
	expectStopClear,
	git,
	holdRepoPerCase,
	holdThenCommit,
	mark,
	OTHER_FILE,
	PRICE,
	pushWarn,
} from "./lib/review-hold-gate-testkit.ts";

holdRepoPerCase();

describe("review-hold-gate.js — the marker's other readers", () => {
	describe("a staged-review marker, with session code outside its commit", () => {
		it("passes the Stop nag where the file outside paths= is a neighbour's", () => {
			holdThenCommit("a neighbour");
			expectStopClear();
		});

		it("passes the Stop nag and the push warning where paths= names the file too", () => {
			holdThenCommit("this session");
			mark(
				{
					tier: "escalated",
					areas: "money",
					tree: git("rev-parse", "HEAD^{tree}"),
					paths: `${OTHER_FILE}, ${PRICE}`,
				},
				git("rev-parse", "HEAD~1"),
			);
			expectStopClear();
			git("add", "-N", OTHER_FILE);
			expect(commit([OTHER_FILE]).status).toBe(0);
			expect(pushWarn()).not.toContain("no code review covers");
		});
	});
});
