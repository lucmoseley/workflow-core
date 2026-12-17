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

describe("a merge carries a row whose sides changed different files of its closure (#4514), or one file git merged cleanly (#6784)", () => {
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
