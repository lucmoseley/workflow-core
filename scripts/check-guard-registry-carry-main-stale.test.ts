// @vitest-environment node
// #8184

import { describe, expect, it } from "vitest";
import {
	GUARD,
	repoFrom,
	sideChangedOnStaleMain,
} from "./lib/guard-registry-carry-testkit.ts";
import { ANCHORS } from "./lib/guard-registry-testkit.ts";

describe("a merge carries a row whose sides changed different files of its closure (#4514), or one file git merged cleanly (#6784)", () => {
	it("passes a merge of main into a branch, carrying nothing, where main already holds the row stale (#4582)", () => {
		const { git, tryGit, hooks } = repoFrom(sideChangedOnStaleMain);
		hooks();
		git("checkout", "-q", "side");

		git("merge", "--no-ff", "--no-commit", "main");
		const merged = JSON.parse(git("show", `:${ANCHORS}`))[GUARD];
		const r = tryGit("commit", "--no-edit");

		expect(r.status, r.stderr).toBe(0);
		expect(r.stderr).toMatch(/already in HEAD or [0-9a-f]{40}/);
		expect(r.stderr).not.toContain(`carried ${GUARD}`);
		expect(JSON.parse(git("show", `HEAD:${ANCHORS}`))[GUARD]).toBe(merged);
	});

	it("passes a plain `git merge` of main at pre-merge-commit where main already holds the row stale (#4582)", () => {
		const { git, tryGit, hooks } = repoFrom(sideChangedOnStaleMain);
		hooks();
		git("checkout", "-q", "side");

		const r = tryGit("merge", "--no-ff", "--no-edit", "main");

		expect(r.status, r.stderr).toBe(0);
		expect(git("log", "-1", "--format=%P").trim().split(" ")).toHaveLength(2);
	});
});
