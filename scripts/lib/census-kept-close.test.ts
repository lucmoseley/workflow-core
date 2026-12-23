// #8470
// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { readCensusRefusal } from "./census-close.js";
import { readReach } from "./census-commit.mts";
import {
	anchorRow,
	buildCensus,
	buildHeadCommit,
	commitAll,
	DATA,
	dir,
	GUARD,
	owesAtHead,
	putWord,
	setUpMeasuredRepo,
} from "./census-commit-testkit.ts";
import { watchReplays } from "./census-kept-testkit.ts";
import { NO_CEILING } from "./git-ceiling.js";
import { writeIn } from "./repo-tree-testkit.ts";

const ANCHORS = "scripts/instruction-surface-anchors.json";

setUpMeasuredRepo();

const { ceiling, ranFile, takeRuns, takeTreeCalls, storeDir } = watchReplays(
	() => dir,
);

beforeEach(() => {
	takeTreeCalls();
});

const buildCountedPayloads = () => [
	{
		name: "says",
		argv: ["sh", "-c", `echo ran >> "$RAN"; node ${GUARD}`],
		stdin: "",
		env: { RAN: ranFile() },
	},
];

describe("a close over commits already replayed (#8470)", () => {
	const anchor = () => {
		const row = anchorRow(buildCountedPayloads());
		writeIn(dir, ANCHORS, JSON.stringify({ guards: { [GUARD]: row } }));
		commitAll("anchor");
		return row;
	};
	const changeQuietly = (note: string) => {
		writeIn(dir, DATA, JSON.stringify({ word: "", note }));
		commitAll(`${note} (#12)`);
	};
	const close = () =>
		readCensusRefusal(dir, 12, {
			since: "2020-01-01T00:00:00Z",
			ceiling,
		}).refusal;

	it("runs nothing the after-commit check ran, and a second close runs nothing at all", () => {
		const row = anchor();
		changeQuietly("first");
		owesAtHead(row);
		expect(takeRuns()).toHaveLength(2);
		expect(close()).toBe("");
		expect(takeRuns()).toHaveLength(0);
		expect(takeTreeCalls()).toEqual([]);
	});

	it("runs only a new commit's side", () => {
		anchor();
		changeQuietly("first");
		expect(close()).toBe("");
		expect(takeRuns()).toHaveLength(2);
		changeQuietly("second");
		takeTreeCalls();
		expect(close()).toBe("");
		expect(takeRuns()).toHaveLength(1);
		expect(takeTreeCalls().filter((w) => w.includes("checkout"))).toHaveLength(
			1,
		);
		expect(close()).toBe("");
		expect(takeRuns()).toHaveLength(0);
		expect(takeTreeCalls()).toEqual([]);
	});

	it("refuses alike from kept outputs", () => {
		anchor();
		writeIn(dir, DATA, "null\n");
		commitAll("Break the guard (#12)");
		const first = close();
		expect(first).toContain(GUARD);
		takeRuns();
		expect(close()).toBe(first);
		expect(takeRuns()).toHaveLength(0);
	});
});

describe("readReach over kept reader maps (#8470)", () => {
	const reach = (row = anchorRow()) =>
		readReach(dir, buildHeadCommit(), buildCensus(row), NO_CEILING);
	const readStoredMaps = () => fs.readdirSync(storeDir("census-readers"));
	const emptyMaps = () => {
		for (const name of readStoredMaps()) {
			const file = path.join(storeDir("census-readers"), name);
			const { key } = JSON.parse(fs.readFileSync(file, "utf8"));
			fs.writeFileSync(file, JSON.stringify({ key, value: [] }));
		}
	};

	it("reads a commit's map from the store", () => {
		putWord("two");
		const first = reach();
		expect(first.rels).toEqual([GUARD]);
		expect([...reach().throughUnhashed]).toEqual([...first.throughUnhashed]);
		emptyMaps();
		expect(reach().rels).toEqual([]);
	});

	it("works a map out again where the entry is unreadable or the row's entries changed", () => {
		putWord("two");
		reach();
		emptyMaps();
		const row = anchorRow([
			{ name: "other", argv: ["node", "scripts/lib/said.js"], stdin: "" },
		]);
		expect(reach(row).rels).toEqual([GUARD]);
		for (const name of readStoredMaps())
			fs.writeFileSync(path.join(storeDir("census-readers"), name), "{");
		expect(reach().rels).toEqual([GUARD]);
	});

	it("leaves a file only the working tree holds out of a commit's map", () => {
		putWord("two");
		writeIn(dir, "scripts/lib/new-guard.js", 'require("../data.json");\n');
		const census = {
			guards: {
				[GUARD]: anchorRow(),
				"scripts/lib/new-guard.js": anchorRow([
					{
						name: "new",
						argv: ["node", "scripts/lib/new-guard.js"],
						stdin: "",
					},
				]),
			},
			reads: [],
		};
		expect(readReach(dir, buildHeadCommit(), census, NO_CEILING).rels).toEqual([
			GUARD,
		]);
	});
});
