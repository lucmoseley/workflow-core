// @vitest-environment node
// #8184

import { describe, expect, it } from "vitest";
import {
	buildEnv,
	GUARD,
	LIB_A,
	LIB_B,
	lines,
	mainChangedA,
	mergeRepo,
	repoFrom,
	sideChangedOnStaleMain,
} from "./lib/guard-registry-carry-testkit.ts";
import { ANCHORS, readAnchors, run } from "./lib/guard-registry-testkit.ts";

describe("a merge carries a row whose sides changed different files of its closure (#4514), or one file git merged cleanly (#6784)", () => {
	it("never carries a row the merged-in side left stale", () => {
		const { root, git, tryGit, change, hooks } = repoFrom(mainChangedA);
		change("side", { [LIB_B]: lines("b() { exit 1; }") }, { stale: true });
		const before = readAnchors(root)[GUARD];
		hooks();

		git("merge", "--no-ff", "--no-commit", "side");
		const r = tryGit("commit", "--no-edit");

		expect(r.status).not.toBe(0);
		expect(r.stderr).toMatch(
			new RegExp(`not carried ${GUARD} — it is not fresh on [0-9a-f]{40}`),
		);
		expect(JSON.parse(git("show", `:${ANCHORS}`))[GUARD]).toBe(before);
	});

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

	it("never carries a row HEAD left stale", () => {
		const { root, git, change } = mergeRepo();
		change("main", { [LIB_A]: lines("a() { exit 1; }") }, { stale: true });
		change("side", { [LIB_B]: lines("b() { exit 1; }") });
		const theirs = JSON.parse(git("show", `side:${ANCHORS}`))[GUARD];

		git("merge", "--no-ff", "--no-commit", "side");
		const r = run(root, ["--against", "HEAD"], { env: buildEnv(root) });

		expect(r.code).toBe(0);
		expect(r.json).toHaveProperty("carried", []);
		expect(r.report).not.toContain(`carried ${GUARD}`);
		expect(JSON.parse(git("show", `:${ANCHORS}`))[GUARD]).toBe(theirs);
	});
});
