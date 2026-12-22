// @vitest-environment node

import { describe, expect, it } from "vitest";
import { classifyReach, readReach, settleRows } from "./census-commit.mts";
import {
	anchorRow,
	buildCensus,
	buildHeadCommit,
	commitAll,
	commitFile,
	DATA,
	dir,
	GUARD,
	LIB,
	openMerge,
	owesAtHead,
	PAYLOADS,
	putWord,
	type Row,
	say,
	setUpMeasuredRepo,
} from "./census-commit-testkit.ts";
import { NO_CEILING } from "./git-ceiling.js";
import { writeIn } from "./repo-tree-testkit.ts";

setUpMeasuredRepo();

const reachAtHead = (row: Row) =>
	readReach(dir, buildHeadCommit(), buildCensus(row), NO_CEILING);

describe("readReach", () => {
	it("names a row through each file that reached it, and apart those its digest leaves out", () => {
		const row = anchorRow();
		writeIn(dir, DATA, '{ "word": "!" }\n');
		say("two");
		const reach = reachAtHead(row);
		expect(reach.rels).toEqual([GUARD]);
		expect(reach.through.get(GUARD)?.sort()).toEqual([DATA, LIB]);
		expect(reach.throughUnhashed.get(GUARD)).toEqual([DATA]);
	});

	it("reaches nothing through a file no row reads", () => {
		const row = anchorRow();
		commitFile("README.md", "two\n");
		expect(reachAtHead(row).rels).toEqual([]);
	});
});

describe("a row a commit reached only through a file its digest leaves out (#8318)", () => {
	it("is owed by the commit that moved it, and not by a later one", () => {
		say("");
		const row = anchorRow();
		putWord("!");
		expect(owesAtHead(row).moved[GUARD]?.why).toBe("outcome-moved");
		putWord("!", { other: 1 });
		const later = owesAtHead(row);
		expect(later.moved).toEqual({});
		expect(later.staleBefore).toEqual([]);
	});

	it.each([
		["with payloads", PAYLOADS],
		["with none to replay", []],
	])(
		"is not owed at a merge by a merged branch's change, %s (pair: is owed at a merge that moved it itself, though the guard's library had moved on main alone)",
		(_what, payloads) => {
			say("");
			const row = anchorRow(payloads);
			openMerge(() => putWord("!"));
			commitAll("merge");
			const owes = owesAtHead(row);
			expect(owes.moved).toEqual({});
			expect(owes.unchecked).toEqual([]);
			expect(owes.staleBefore).toEqual([GUARD]);
		},
	);

	it("is owed at a merge that moved it itself, though the guard's library had moved on main alone", () => {
		const row = anchorRow();
		openMerge(
			() => commitFile("side.md", "side\n"),
			() => say(""),
		);
		putWord("!");
		expect(owesAtHead(row).moved[GUARD]?.why).toBe("outcome-moved");
	});

	it("throws a payload fault only once the row is settled", () => {
		const row = anchorRow();
		putWord("!");
		const reach = reachAtHead(row);
		const broken = { [GUARD]: { ...row, payloads: [{ name: 1 }] } };
		const rows = [...classifyReach(reach, broken)];
		const faults = rows.map((r) => r.move === "fault" && r.fault);
		expect(faults).toEqual([expect.any(Error)]);
		expect(() =>
			settleRows(dir, reach, { rows, passed: null }, NO_CEILING),
		).toThrow(faults[0] || undefined);
	});
});
