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
import { type GitCeiling, NO_CEILING } from "./git-ceiling.js";
import { writeIn } from "./repo-tree-testkit.ts";

const ANCHORS = "scripts/instruction-surface-anchors.json";

setUpMeasuredRepo();

let asked: string[];

const watching: GitCeiling = {
	git: (args, opts, what) => {
		asked.push(what);
		return NO_CEILING.git(args, opts, what);
	},
	msLeft: NO_CEILING.msLeft,
};

const TREE_CALL = /^git (init|checkout|clean)/;

const takeTreeCalls = () => asked.splice(0).filter((w) => TREE_CALL.test(w));

const ranFile = () => path.join(dir, ".git", "ran");

const countRuns = () => {
	const ran = fs.existsSync(ranFile())
		? fs.readFileSync(ranFile(), "utf8").length
		: 0;
	fs.rmSync(ranFile(), { force: true });
	return ran;
};

const buildCountedPayloads = () => [
	{
		name: "says",
		argv: ["sh", "-c", `printf . >> "$RAN"; node ${GUARD}`],
		stdin: "",
		env: { RAN: ranFile() },
	},
];

const storeDir = (name: string) =>
	path.join(dir, ".git", "workflow-core", name);

beforeEach(() => {
	asked = [];
});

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
			ceiling: watching,
		}).refusal;

	it("runs nothing the after-commit check ran, and a second close runs nothing at all", () => {
		const row = anchor();
		changeQuietly("first");
		owesAtHead(row);
		expect(countRuns()).toBe(2);
		expect(close()).toBe("");
		expect(countRuns()).toBe(0);
		expect(takeTreeCalls()).toEqual([]);
	});

	it("runs only a new commit's side", () => {
		anchor();
		changeQuietly("first");
		expect(close()).toBe("");
		expect(countRuns()).toBe(2);
		changeQuietly("second");
		asked = [];
		expect(close()).toBe("");
		expect(countRuns()).toBe(1);
		expect(takeTreeCalls().filter((w) => w.includes("checkout"))).toHaveLength(
			1,
		);
		expect(close()).toBe("");
		expect(countRuns()).toBe(0);
		expect(takeTreeCalls()).toEqual([]);
	});

	it("refuses alike from kept outputs", () => {
		anchor();
		writeIn(dir, DATA, "null\n");
		commitAll("Break the guard (#12)");
		const first = close();
		expect(first).toContain(GUARD);
		countRuns();
		expect(close()).toBe(first);
		expect(countRuns()).toBe(0);
	});
});

describe("readReach over kept reader maps (#8470)", () => {
	const reach = (row = anchorRow()) =>
		readReach(dir, buildHeadCommit(), buildCensus(row), NO_CEILING);
	const storedMaps = () => fs.readdirSync(storeDir("census-readers"));
	const emptyMaps = () => {
		for (const name of storedMaps()) {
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
		for (const name of storedMaps())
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
