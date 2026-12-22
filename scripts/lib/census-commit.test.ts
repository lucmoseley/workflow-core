// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	anchorRow,
	commitAll,
	commitFile,
	dir,
	GUARD,
	LIB,
	openMerge,
	owesAtHead,
	putWord,
	say,
	setUpMeasuredRepo,
} from "./census-commit-testkit.ts";
import { CeilingPassed, NO_CEILING } from "./git-ceiling.js";
import { writeIn } from "./repo-tree-testkit.ts";

setUpMeasuredRepo();

describe("what a commit owes the census", () => {
	it("owes a fresh row whose outcome it moved", () => {
		const row = anchorRow();
		say("");
		const owes = owesAtHead(row);
		expect(Object.keys(owes.guards)).toEqual([GUARD]);
		expect(owes.recheckMoved[GUARD]?.why).toBe("outcome-moved");
		expect(owes.staleBefore).toEqual([]);
	});

	it("owes nothing for a row already owed at its parent that it moved no further (#8297) (pair: owes a row already owed at its parent whose outcome it moved again)", () => {
		const row = anchorRow();
		say("");
		commitFile(LIB, 'module.exports = { said: "".trim() };\n');
		const owes = owesAtHead(row);
		expect(owes.guards).toEqual({});
		expect(owes.staleBefore).toEqual([GUARD]);
		expect(owes.isMerge).toBe(false);
	});

	it("owes a row already owed at its parent whose outcome it moved again", () => {
		const row = anchorRow();
		say("");
		commitFile(LIB, "process.exitCode = 3;\nmodule.exports = { said: '' };\n");
		expect(Object.keys(owesAtHead(row).guards)).toEqual([GUARD]);
	});

	it("replays nothing for a row it moved back to the digest its anchor holds (pair: owes a fresh row whose outcome it moved)", () => {
		const row = anchorRow();
		say("two");
		say("one");
		const owes = owesAtHead(row);
		expect(owes.recheckMoved).toEqual({});
		expect(owes.replayed).toEqual([]);
	});

	it("owes a row whose guard it deleted, though the file is back on disk", () => {
		const row = anchorRow();
		const body = fs.readFileSync(path.join(dir, GUARD), "utf8");
		fs.rmSync(path.join(dir, GUARD));
		commitAll("drop the guard");
		writeIn(dir, GUARD, body);
		const owes = owesAtHead(row);
		expect(Object.keys(owes.guards)).toEqual([GUARD]);
		expect(owes.digests[GUARD]).toBeNull();
	});

	it("owes a fresh row it moved only through a file the digest leaves out", () => {
		say("");
		const row = anchorRow();
		putWord("!");
		const owes = owesAtHead(row);
		expect(owes.guards).toEqual({});
		expect(owes.moved[GUARD]?.why).toBe("outcome-moved");
	});

	it("leaves such a row with no payloads unchecked", () => {
		const row = anchorRow([]);
		putWord("!");
		expect(owesAtHead(row).unchecked).toEqual([GUARD]);
	});

	it("owes nothing at a merge for a row a merged branch moved (#8179) (pair: owes a fresh row whose outcome it moved)", () => {
		const row = anchorRow();
		openMerge(() => say(""));
		commitAll("merge");
		const owes = owesAtHead(row);
		expect(owes.isMerge).toBe(true);
		expect(owes.guards).toEqual({});
		expect(owes.staleBefore).toEqual([GUARD]);
	});

	it("names a reached row unclassified where the ceiling passes before its digest is read (#7886) (pair: owes a fresh row whose outcome it moved)", () => {
		const row = anchorRow();
		say("");
		const passing = new CeilingPassed("passed before the parents");
		const owes = owesAtHead(row, {
			...NO_CEILING,
			git: (args, opts, asked) => {
				if (asked === "git rev-parse HEAD^@") throw passing;
				return NO_CEILING.git(args, opts, asked);
			},
		});
		expect(owes.unclassified).toEqual([GUARD]);
		expect(owes.passed).toBe(passing);
		expect(owes.readsUnchecked).toBe(true);
	});
});
