// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readInProgress, readInProgressAt } from "./commit-in-progress.js";
import {
	committedRepoTemplate,
	cutWorktree,
	defineTemplate,
	mkDirOutsideRepo,
	mkScratchDir,
} from "./git-fixture.ts";

const committed = defineTemplate(committedRepoTemplate);

const dirs: string[] = [];
afterEach(() => {
	for (const d of dirs.splice(0))
		fs.rmSync(d, { recursive: true, force: true });
});

const gitDirOf = (tree: string) =>
	execFileSync("git", ["-C", tree, "rev-parse", "--absolute-git-dir"], {
		encoding: "utf8",
	}).trim();

function repoWithWorktree() {
	const scratch = mkScratchDir("commit-in-progress-");
	dirs.push(scratch);
	const root = committed.instantiate(path.join(scratch, "repo"));
	return { root, wt: cutWorktree(root) };
}

function mark(gitDir: string, marker: string) {
	const at = path.join(gitDir, marker);
	if (marker.startsWith("rebase-") && !marker.includes("/"))
		fs.mkdirSync(at, { recursive: true });
	else {
		fs.mkdirSync(path.dirname(at), { recursive: true });
		fs.writeFileSync(at, "");
	}
}

const ops = (tree: string) => {
	const r = readInProgress(tree);
	if (!r.ok) throw new Error(r.why);
	return r.operations.map((e) => e.operation);
};

describe("readInProgress", () => {
	it.each([
		["rebase-merge", "rebase"],
		["rebase-apply/rebasing", "rebase-apply"],
		["rebase-apply", "am"],
		["CHERRY_PICK_HEAD", "cherry-pick"],
		["REVERT_HEAD", "revert"],
		["MERGE_HEAD", "merge"],
	])("names %s as %s, in a linked worktree's own git dir", (marker, op) => {
		const { root, wt } = repoWithWorktree();
		mark(gitDirOf(wt), marker);
		expect(ops(wt)).toEqual([op]);
		expect(ops(root)).toEqual([]);
	});

	it("lists every standing marker in precedence order", () => {
		const { wt } = repoWithWorktree();
		mark(gitDirOf(wt), "MERGE_HEAD");
		mark(gitDirOf(wt), "rebase-merge");
		expect(ops(wt)).toEqual(["rebase", "merge"]);
	});

	it("reports git's failure outside a repository rather than none", () => {
		const outside = mkDirOutsideRepo("commit-in-progress-none-");
		dirs.push(outside);
		const r = readInProgress(outside);
		expect(r.ok).toBe(false);
	});
});

describe("readInProgressAt", () => {
	it("reads a hook's git dir directly, and an empty one as none", () => {
		const { wt } = repoWithWorktree();
		mark(gitDirOf(wt), "rebase-apply/rebasing");
		expect(readInProgressAt(gitDirOf(wt)).map((e) => e.operation)).toEqual([
			"rebase-apply",
		]);
		expect(readInProgressAt("")).toEqual([]);
	});
});
