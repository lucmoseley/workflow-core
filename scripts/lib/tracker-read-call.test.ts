// @vitest-environment node

import { describe, expect, it } from "vitest";
import { isTrackerOnlyCall } from "./tracker-read-call.mts";

const buildBash = (command: string) => ({ name: "Bash", input: { command } });

describe("isTrackerOnlyCall", () => {
	it.each([
		"gh issue view 1",
		"cd /repo && gh issue view 1 --json body --jq .body | head -40",
		"gh issue list --search BOOM",
		"timeout 30 gh search issues BOOM",
		"gh api repos/o/t/issues/1/comments --jq '.[].body'",
		"gh api /repos/o/t/issues?state=closed",
	])("takes %s as a tracker read", (command) => {
		expect(isTrackerOnlyCall(buildBash(command))).toBe(true);
	});

	it.each([
		"gh issue view 1; node scripts/check.js",
		"gh issue view 1 && cat log.txt | grep BOOM",
		"gh pr view 3",
		"gh api repos/o/t/pulls/3",
		"cd /repo",
		"echo $(gh issue view 1)",
		"gh issue view 1 | node scripts/check.js",
		"gh issue list --json number --jq '.[].number' | xargs -n1 node scripts/claim-issue.js",
	])("takes %s as printing more than the tracker", (command) => {
		expect(isTrackerOnlyCall(buildBash(command))).toBe(false);
	});

	it("takes no other tool's call as a tracker read", () => {
		expect(
			isTrackerOnlyCall({
				name: "Read",
				input: { command: "gh issue view 1" },
			}),
		).toBe(false);
	});
});
