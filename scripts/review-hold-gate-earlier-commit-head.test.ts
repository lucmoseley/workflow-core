// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
	afterEarlierCommit,
	commit,
	expectStopClear,
	git,
	holdRepoPerCase,
	markWith,
	PRICE,
	pushWarn,
	stopNag,
} from "./lib/review-hold-gate-testkit.ts";

holdRepoPerCase();

describe("review-hold-gate.js — the marker's other readers", () => {
	describe("a staged-review marker, after an earlier commit", () => {
		it("passes the hold but leaves the Stop nag and the push warning owed for this session's earlier commit where base= is HEAD", () => {
			afterEarlierCommit("this session");
			markWith(git("rev-parse", "HEAD"));
			const r = commit([PRICE]);
			expect(r.stderr).toBe("");
			expect(r.status).toBe(0);
			expect(stopNag()).toContain("ahead of this session's start point");
			expect(pushWarn()).toContain("ahead of this session's start point");
		});

		it("passes the hold, the Stop nag and the push warning where base= is HEAD and the earlier commit is a neighbour's", () => {
			afterEarlierCommit("a neighbour");
			markWith(git("rev-parse", "HEAD"));
			const r = commit([PRICE]);
			expect(r.stderr).toBe("");
			expect(r.status).toBe(0);
			expectStopClear();
			expect(pushWarn()).not.toContain("no code review covers");
		});
	});
});
