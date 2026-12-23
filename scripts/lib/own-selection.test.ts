// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	cutWorktree,
	defineTemplate,
	identityRepoTemplate,
	scratchPerCase,
} from "./git-fixture.ts";
import { ownSelection } from "./own-selection.js";
import { gitIn } from "./repo-tree-testkit.ts";
import { buildCommitLedgerOf } from "./run-vitest-own-work-testkit.ts";
import { buildLedgerOf } from "./run-vitest-testkit.ts";

const commitFiles = (dir: string, text: string, ...files: string[]) => {
	for (const f of files) fs.writeFileSync(path.join(dir, f), text);
	gitIn(dir, "add", ...files);
	gitIn(dir, "commit", "-qm", text);
};

const template = defineTemplate((dir) => {
	identityRepoTemplate(dir);
	commitFiles(dir, "base\n", "both.js", "upstream.js");
});
const scratch = scratchPerCase("own-selection-");
const repo = () => template.instantiate(scratch());

const select = (root: string, written: string[] = [], writtenIn = root) =>
	ownSelection(root, "me", {
		ledger: buildLedgerOf(written),
		commitLedger: buildCommitLedgerOf({ me: [] }),
		writtenIn,
	});

describe("a file no ledger records this session writing (#8432)", () => {
	const wrote = (root: string) => {
		fs.writeFileSync(path.join(root, "bash.js"), "1\n");
		return root;
	};
	const left = { mine: [], unattributed: ["bash.js"] };

	it("is this session's own in a linked worktree", () => {
		expect(select(wrote(cutWorktree(repo())))).toMatchObject({
			mine: ["bash.js"],
			unattributed: [],
			uncommitted: ["bash.js"],
		});
	});

	it("is unattributed in a shared checkout", () => {
		expect(select(wrote(repo()))).toMatchObject(left);
	});

	it("is unattributed in a launch snapshot of a shared checkout, itself a linked worktree", () => {
		const shared = repo();
		expect(select(wrote(cutWorktree(shared)), [], shared)).toMatchObject(left);
	});

	it("leaves out what a merge in progress took whole from upstream", () => {
		const shared = repo();
		const tree = cutWorktree(shared);
		commitFiles(shared, "theirs\n", "both.js", "upstream.js", "new.js");
		commitFiles(tree, "mine\n", "both.js");
		expect(() => gitIn(tree, "merge", "-q", "main")).toThrow();
		expect(select(wrote(tree))).toMatchObject({
			mine: ["bash.js", "both.js"],
			unattributed: [],
		});
	});

	it("selects on where a staged file was moved away unstaged", () => {
		const tree = wrote(cutWorktree(repo()));
		gitIn(tree, "add", "bash.js");
		fs.renameSync(path.join(tree, "bash.js"), path.join(tree, "moved.js"));
		expect(select(tree)?.uncommitted).toEqual(["moved.js"]);
	});

	it("carries a file replaced by a directory", () => {
		const tree = cutWorktree(repo());
		fs.rmSync(path.join(tree, "both.js"));
		fs.mkdirSync(path.join(tree, "both.js"));
		fs.writeFileSync(path.join(tree, "both.js/inner.js"), "1\n");
		expect(select(tree)?.uncommitted).toEqual(["both.js", "both.js/inner.js"]);
	});
});
