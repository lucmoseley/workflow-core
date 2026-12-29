// @vitest-environment node

import { describe, expect, it } from "vitest";
import { fileBumps, withBumpStub } from "./lib/release-plugin-bump-testkit.ts";
import "./lib/release-plugin-testkit.ts";

describe("release-plugin, a bump issue that fails to file", () => {
	it("files the other trackers' bump issues where one tracker refuses, and reports the retry command (#242)", () =>
		withBumpStub("[]", (gh, calls) => {
			const r = fileBumps(gh, [
				"adopter-a/repo",
				"adopter-b/forbidden-repo",
				"adopter-c/repo",
			]);
			expect(r.status).toBe(1);
			expect(r.stdout).toContain("git push origin v2.3.4");
			expect(r.stdout).toContain(
				"filed bump issues: adopter-a/repo, adopter-c/repo",
			);
			expect(r.stdout).toContain(
				"adopter-b/forbidden-repo (gh: HTTP 403: Resource not accessible)",
			);
			expect(r.stdout).toContain(
				"retry: gh api --method POST repos/adopter-b/forbidden-repo/issues",
			);
			expect(calls()).toContain("repos/adopter-c/repo/issues -f");
		}));

	it("reports a created issue gh answers with no number as a failed bump whose retry checks for it before filing it again (#6311; pair: the #242 403 case still retries the write)", () =>
		withBumpStub("[]", (gh) => {
			const r = fileBumps(gh, ["adopter-d/numberless-repo", "adopter-c/repo"]);
			expect(r.status).toBe(1);
			expect(r.stdout).toContain("filed bump issues: adopter-c/repo");
			expect(r.stdout).toContain(
				"adopter-d/numberless-repo (gh's created issue: field number is not a number; the write may have landed, and the steps after it were skipped)\n    retry: gh issue list --repo adopter-d/numberless-repo --label origin:release-bump --search '\"Bump workflow-core to v2.3.4\" in:title'; where it lists none once search has caught up, gh api --method POST repos/adopter-d/numberless-repo/issues",
			);
			expect(r.stdout).not.toContain(
				"retry: gh api --method POST repos/adopter-d/numberless-repo",
			);
		}));
});
