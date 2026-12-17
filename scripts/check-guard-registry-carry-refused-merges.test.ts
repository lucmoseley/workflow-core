// @vitest-environment node
// #8184

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	eachSideChanged,
	GUARD,
	LIB_A,
	LIB_B,
	lines,
	mergeRepo,
	REMEDY,
	repoFrom,
} from "./lib/guard-registry-carry-testkit.ts";
import { parseGateRefusal } from "./lib/lander-git.js";

describe("a merge carries a row whose sides changed different files of its closure (#4514), or one file git merged cleanly (#6784)", () => {
	it("refuses an octopus merge with no row carried, in a line the queue lander's fix ticket keeps", () => {
		const { git, tryGit, change, hooks } = mergeRepo();
		git("branch", "third");
		change("main", { [LIB_A]: lines("a() { exit 1; }") });
		change("side", { [LIB_B]: lines("b() { exit 1; }") }, { stale: true });
		change("third", { "third.txt": lines("third") }, { stale: true });
		hooks();

		git("merge", "--no-ff", "--no-commit", "side", "third");
		const r = tryGit("commit", "--no-edit");

		expect(r.status).not.toBe(0);
		const why =
			"no row carried across this merge: a merge of 2 heads carries none";
		expect(r.stderr).toContain(why);
		expect(parseGateRefusal([r.stderr, ...REMEDY].join("\n"))).toContain(why);
	});

	it("never carries a row whose library the merge commit itself changes, matching neither parent", () => {
		const { root, git, tryGit, hooks } = repoFrom(eachSideChanged);
		hooks();

		git("merge", "--no-ff", "--no-commit", "side");
		fs.writeFileSync(path.join(root, LIB_B), lines("b() { exit 3; }"));
		git("add", LIB_B);
		const r = tryGit("commit", "--no-edit");

		expect(r.status).not.toBe(0);
		expect(r.stderr).toContain(
			`not carried ${GUARD} — the merge itself changed ${LIB_B}`,
		);
	});
});
