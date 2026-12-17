import { describe, expect, it } from "vitest";
import {
	commit,
	git,
	holdRepoPerCase,
	holdThenCommit,
	mark,
	otherFile,
	PRICE,
	pushWarn,
	stopNag,
} from "./lib/review-hold-gate-testkit.ts";

holdRepoPerCase();

describe("review-hold-gate.js — the marker's other readers", () => {
	describe("a staged-review marker, with session code outside its commit", () => {
		it("leaves the Stop nag owed for this session's uncommitted file outside paths=, and the push warning once it is committed (#1840)", () => {
			holdThenCommit("this session");
			const reason = stopNag();
			expect(reason).toContain(`its paths= leaves out ${otherFile}`);
			expect(reason).toMatch(
				/one of the session's whole change sets base=[0-9a-f]{40}, its start point, and names every path this session wrote in paths=/,
			);
			git("add", "-N", otherFile);
			expect(commit([otherFile]).status).toBe(0);
			expect(pushWarn()).toContain(`its paths= leaves out ${otherFile}`);
		});

		it("names the rejection to a session the Stop nag already fired on at the escalated tier, once per marker written (#1772)", () => {
			holdThenCommit("this session", { nagFirst: true });
			const rejected = `its paths= leaves out ${otherFile}`;
			const reason = stopNag();
			expect(reason).toContain(rejected);
			expect(reason).toContain("Run the code-review skill");
			expect(stopNag()).toBe("");
			mark(
				{
					tier: "mission-critical",
					areas: "money",
					tree: git("rev-parse", "HEAD^{tree}"),
					paths: PRICE,
				},
				git("rev-parse", "HEAD~1"),
			);
			expect(stopNag()).toContain(rejected);
		});
	});
});
