// @vitest-environment node

import { describe, expect, it } from "vitest";
import { selectTouched } from "./touched-tests.js";
import {
	buildGithead,
	copyMerge,
	selectMerge,
} from "./touched-tests-merge-testkit.ts";
import { EDGES, git, MERGE_PARENTS_ENV } from "./touched-tests-testkit.ts";

describe("a merge's own content under `head` (#5334)", () => {
	it("selects no test that only main's incoming paths reach, and says so worded for the merge", () => {
		const { dir, main } = copyMerge("disjoint");
		const head = git(dir, "rev-parse", "HEAD");
		const { changed, files, banner } = selectMerge(dir);
		expect(changed).toEqual([]);
		expect(files).toEqual([]);
		expect(banner).toContain(
			`NO TOUCHED TESTS — no test file is edited, imports or reads a file this merge's own content over HEAD ${head.slice(0, 12)} and the merged-in ${main.slice(0, 12)} changed, so nothing ran.`,
		);
		expect(banner).toContain(
			"Tests reading one side's change through the other's are left to the lander's full suite (#2930, #5334).",
		);
	});

	it("selects exactly the tests a file both sides changed and git auto-merged reaches", () => {
		const { changed, files, banner } = selectMerge(copyMerge("both").dir);
		expect(changed).toEqual(["lib/a.js"]);
		expect(files).toEqual(["lib/a.test.ts"]);
		expect(banner).toContain(
			"TOUCHED TESTS ONLY — 1 test file(s) this merge's own content over HEAD",
		);
	});

	it("selects a hand-resolved conflict's tests with MERGE_HEAD present, main-only paths adding nothing", () => {
		const { dir } = copyMerge("conflicted");
		expect(git(dir, "rev-parse", "-q", "--verify", "MERGE_HEAD")).not.toBe("");
		expect(selectMerge(dir).files).toEqual(["lib/setup.test.ts"]);
	});

	it("reads the parents off GITHEAD_<sha> where git has written no MERGE_HEAD yet, as pre-merge-commit sees them", () => {
		const premerge = copyMerge("premerge");
		expect(selectMerge(premerge.dir, buildGithead(premerge)).files).toEqual([
			"lib/a.test.ts",
		]);
	});

	it("takes the same merge content on pytest's route, naming the lander's full suite as the net", () => {
		const { changed, banner } = selectTouched(copyMerge("pytest").dir, {
			from: "head",
			env: {},
			suite: "pytest",
			loadEdges: () => EDGES,
			renderEdges: () => EDGES,
		});
		expect(changed).toEqual(["scripts/m/scan.py"]);
		expect(banner).toContain("this merge's own content over HEAD");
		expect(banner).toContain(
			"Tests reading one side's change through the other's are left to the lander's full suite (#2930, #5334).",
		);
	});

	it("falls back to the tree's changes over HEAD where no merge parent will read, with no crash", () => {
		const overHead = ["doc.test.ts", "lib/a.test.ts"];
		const premerge = copyMerge("premerge");
		const both = copyMerge("both");
		expect(selectMerge(premerge.dir).files).toEqual(overHead);
		expect(selectMerge(premerge.dir).banner).not.toContain("MERGE");
		const unread = selectMerge(both.dir, { [MERGE_PARENTS_ENV]: "no-sha" });
		expect(unread.files).toEqual(overHead);
		expect(unread.banner).toContain(
			`MERGE PARENTS UNREAD — ${MERGE_PARENTS_ENV} holds no list of shas: no-sha, so every change over HEAD is selected`,
		);
		const gone = { [MERGE_PARENTS_ENV]: "f".repeat(40) };
		expect(selectMerge(both.dir, gone).files).toEqual(overHead);
		expect(selectMerge(both.dir, gone).banner).toContain(
			"MERGE PARENTS UNREAD",
		);
		const handedUnread = selectMerge(both.dir, {
			[MERGE_PARENTS_ENV]: "unread: boom",
		});
		expect(handedUnread.files).toEqual(overHead);
		expect(handedUnread.banner).toContain(
			"MERGE PARENTS UNREAD — the committing checkout's merge parents would not read: boom",
		);
	});

	it("leaves a `merge-base` run selecting every path since the merge base, main's included", () => {
		const { dir } = copyMerge("disjoint");
		git(dir, "update-ref", "refs/remotes/origin/main", "HEAD~1");
		expect(
			selectTouched(dir, {
				from: "merge-base",
				ownWork: null,
				env: {},
				loadEdges: () => EDGES,
				renderEdges: () => EDGES,
			}).files,
		).toEqual(["doc.test.ts", "lib/a.test.ts", "lib/setup.test.ts"]);
	});
});
