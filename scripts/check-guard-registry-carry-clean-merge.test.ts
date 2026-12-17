// @vitest-environment node
// #8184

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	GUARD,
	hunksChanged,
	hunksChangedBesideAConflict,
	LIB_A,
	mergeBesideAConflict,
	repoFrom,
} from "./lib/guard-registry-carry-testkit.ts";
import { ANCHORS, readAnchors } from "./lib/guard-registry-testkit.ts";

describe("a merge carries a row whose sides changed different files of its closure (#4514), or one file git merged cleanly (#6784)", () => {
	it("commits the merge with the row fresh, no --review run, where both sides changed different hunks of one library and git merged it cleanly (#6784)", () => {
		const { root, git, tryGit, hooks, fresh } = repoFrom(hunksChanged);
		const before = readAnchors(root)[GUARD];
		hooks();

		git("merge", "--no-ff", "--no-commit", "side");
		const r = tryGit("commit", "--no-edit");

		expect(r.status, r.stderr).toBe(0);
		expect(r.stderr).toContain(
			`carried ${GUARD} across the merge, anchored ${readAnchors(root)[GUARD]}: git merged ${LIB_A}, which both sides changed, cleanly`,
		);
		expect(JSON.parse(git("show", `HEAD:${ANCHORS}`))[GUARD]).not.toBe(before);
		expect(git("status", "--porcelain")).toBe("");
		expect(fresh()).toBe(true);
	});

	it("carries the row where git merged its library cleanly, though a file outside its closure conflicted and was resolved by hand (#6784)", () => {
		const repo = repoFrom(hunksChangedBesideAConflict);
		repo.hooks();

		mergeBesideAConflict(repo);
		const r = repo.tryGit("commit", "--no-edit");

		expect(r.status, r.stderr).toBe(0);
		expect(r.stderr).toContain(`carried ${GUARD} across the merge`);
		expect(repo.fresh()).toBe(true);
	});

	it("refuses a merge where git merged one library both sides changed cleanly, but the merge edited it further, naming the row and the file", () => {
		const { root, git, tryGit, hooks } = repoFrom(hunksChanged);
		hooks();

		git("merge", "--no-ff", "--no-commit", "side");
		fs.appendFileSync(path.join(root, LIB_A), "edited() { :; }\n");
		git("add", LIB_A);
		const r = tryGit("commit", "--no-edit");

		expect(r.status).not.toBe(0);
		expect(r.stderr).toContain(
			`not carried ${GUARD} — both sides changed ${LIB_A}`,
		);
	});
});
