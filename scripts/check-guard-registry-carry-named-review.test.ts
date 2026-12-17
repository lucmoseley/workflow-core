// @vitest-environment node
// #8184

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { writeFaultyGit } from "./lib/git-fault-fake.ts";
import {
	buildEnv,
	GUARD,
	hunksChanged,
	hunksChangedBesideAConflict,
	LIB_A,
	MERGE_TREE_OF_HEAD,
	mergeBesideAConflict,
	repoFrom,
} from "./lib/guard-registry-carry-testkit.ts";
import { ANCHORS } from "./lib/guard-registry-testkit.ts";
import { runInProcess } from "./lib/run-in-process.js";

describe("a named --review inside a merge of two changes to one library (#6504)", () => {
	const bothChanged = () => {
		const repo = repoFrom(hunksChanged);
		repo.git("merge", "--no-ff", "--no-commit", "side");
		return repo;
	};
	const review = (root: string) =>
		runInProcess(
			path.join(root, "scripts", "check-guard-registry.js"),
			["--review", GUARD],
			{ cwd: root, env: buildEnv(root) },
		);

	it("anchors the row with no claim, the library staged as git's clean merge wrote it", () => {
		const { root, git, tryGit, hooks, fresh } = bothChanged();
		hooks();

		const r = review(root);
		git("add", ANCHORS);
		const committed = tryGit("commit", "--no-edit");

		expect(r.status, r.stderr).toBe(0);
		expect(r.stdout).toContain("1 path(s) re-anchored");
		expect(committed.status, committed.stderr).toBe(0);
		expect(fresh()).toBe(true);
	});

	it("anchors the row with no claim where a file outside its closure conflicted, the library staged as git merged it cleanly", () => {
		const repo = repoFrom(hunksChangedBesideAConflict);
		mergeBesideAConflict(repo);

		const r = review(repo.root);

		expect(r.status, r.stderr).toBe(0);
		expect(r.stdout).toContain("1 path(s) re-anchored");
	});

	it("still refuses a library edited past the merge's bytes, which no committed tree holds", () => {
		const { root } = bothChanged();
		fs.appendFileSync(path.join(root, LIB_A), "edited() { :; }\n");
		execFileSync("git", ["add", LIB_A], { cwd: root });

		const r = review(root);

		expect(r.status, r.stderr).toBe(0);
		expect(r.stdout).toContain(`not anchored ${GUARD} — ${LIB_A} is dirty`);
		expect(r.stdout).toContain("0 path(s) re-anchored");
		expect(r.stdout).toContain(`claim ${LIB_A} if yours`);
	});

	it("anchors nothing where git's clean merge of the library goes unread, naming the failure — the pair of 'anchors the row with no claim, the library staged as git's clean merge wrote it' (#7287)", () => {
		const { root } = bothChanged();
		const faulty = writeFaultyGit(
			{ words: MERGE_TREE_OF_HEAD },
			{ script: "echo broken >&2\nexit 128" },
			{ under: path.join(root, ".git") },
		);

		const r = runInProcess(
			path.join(root, "scripts", "check-guard-registry.js"),
			["--review", GUARD],
			{ cwd: root, env: { ...buildEnv(root), WFC_GIT: faulty.git } },
		);

		expect(r.status).toBe(1);
		expect(faulty.hits()).toBe(1);
		expect(r.stdout).toContain(
			"not anchored — git would not say which digest inputs are dirty (git merge-tree failed (broken))",
		);
	});
});
