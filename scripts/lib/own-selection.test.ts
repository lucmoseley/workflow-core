// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	committedRepoTemplate,
	cutWorktree,
	defineTemplate,
	scratchPerCase,
} from "./git-fixture.ts";
import { ownSelection } from "./own-selection.js";
import { buildCommitLedgerOf } from "./run-vitest-own-work-testkit.ts";
import { buildLedgerOf } from "./run-vitest-testkit.ts";

const template = defineTemplate(committedRepoTemplate);
const scratch = scratchPerCase("own-selection-");

describe("a file no ledger records this session writing", () => {
	const select = (root: string, writtenIn?: string) => {
		fs.writeFileSync(path.join(root, "bash-written.js"), "1\n");
		return ownSelection(root, "me", {
			ledger: buildLedgerOf([]),
			commitLedger: buildCommitLedgerOf({ me: [] }),
			...(writtenIn ? { writtenIn } : {}),
		});
	};
	const theirs = { mine: [], unattributed: ["bash-written.js"] };

	it("is this session's own in a linked worktree", () => {
		const tree = cutWorktree(template.instantiate(scratch()));
		expect(select(tree)).toMatchObject({
			mine: ["bash-written.js"],
			unattributed: [],
			uncommitted: ["bash-written.js"],
		});
	});

	it("is unattributed in a shared checkout", () => {
		expect(select(template.instantiate(scratch()))).toMatchObject(theirs);
	});

	it("is unattributed in a launch snapshot of a shared checkout, itself a linked worktree", () => {
		const shared = template.instantiate(scratch());
		expect(select(cutWorktree(shared), shared)).toMatchObject(theirs);
	});
});
