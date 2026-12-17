// @vitest-environment node
// #8184

import path from "node:path";
import { describe, expect, it } from "vitest";
import { writeFaultyGit } from "./lib/git-fault-fake.ts";
import {
	buildEnv,
	GUARD,
	hunksChanged,
	LIB_A,
	MERGE_TREE_OF_HEAD,
	repoFrom,
} from "./lib/guard-registry-carry-testkit.ts";
import { ANCHORS, readAnchors, run } from "./lib/guard-registry-testkit.ts";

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

	it.each([
		[
			"does not parse",
			{ script: "echo garbled\nexit 0" },
			"git ls-files --stage printed an unparsed line: garbled",
		],
		[
			"cannot be listed",
			{ script: "echo broken >&2\nexit 128" },
			"git ls-files failed (broken)",
		],
	])(
		"refuses a merge whose index entry for a library both sides changed %s, naming the failure — the pair of 'commits the merge with the row fresh … git merged it cleanly (#6784)' (#7131)",
		(_, action, failure) => {
			const { root, git } = repoFrom(hunksChanged);
			git("merge", "--no-ff", "--no-commit", "side");
			const faulty = writeFaultyGit(
				{ words: ["ls-files", "-s", "-z", "--", LIB_A] },
				action,
				{ under: path.join(root, ".git") },
			);

			const r = run(root, ["--against", "HEAD"], {
				env: { ...buildEnv(root), WFC_GIT: faulty.git },
			});

			expect(r.code).toBe(1);
			expect(faulty.hits()).toBe(1);
			expect(r.report).toContain(
				`not carried ${GUARD} — the index entry of ${LIB_A} went unread: ${failure}`,
			);
		},
	);

	it("refuses a merge whose clean-merge read of a library both sides changed fails, naming the failure — the pair of 'commits the merge with the row fresh … git merged it cleanly (#6784)' (#7287)", () => {
		const { root, git } = repoFrom(hunksChanged);
		git("merge", "--no-ff", "--no-commit", "side");
		const faulty = writeFaultyGit(
			{ words: MERGE_TREE_OF_HEAD },
			{ script: "echo broken >&2\nexit 128" },
			{ under: path.join(root, ".git") },
		);

		const r = run(root, ["--against", "HEAD"], {
			env: { ...buildEnv(root), WFC_GIT: faulty.git },
		});

		expect(r.code).toBe(1);
		expect(faulty.hits()).toBe(1);
		expect(r.report).toContain(
			`not carried ${GUARD} — git's clean merge of ${LIB_A} went unread: git merge-tree failed (broken)`,
		);
	});
});
