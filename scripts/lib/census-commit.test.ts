// @vitest-environment node
// #8299
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Commit } from "./census-commit.mts";
import {
	classifyReach,
	prefetchCommits,
	readCommitOwes,
	readReach,
	settleQuietMoves,
} from "./census-commit.mts";
import { digestAt, ownDigestAt, readSnapshot } from "./census-digest.js";
import type { GitCeiling } from "./git-ceiling.js";
import { CeilingPassed, NO_CEILING } from "./git-ceiling.js";
import {
	defineTemplate,
	identityRepoTemplate,
	mkScratchDir,
} from "./git-fixture.ts";
import { gitIn, writeIn } from "./repo-tree-testkit.ts";

const GUARD = "scripts/lib/says.js";
const LIB = "scripts/lib/said.js";
const DATA = "scripts/data.json";
const PAYLOADS = [{ name: "says", argv: ["node", GUARD], stdin: "" }];

const measured = defineTemplate((at) => {
	identityRepoTemplate(at);
	writeIn(
		at,
		GUARD,
		'const { said } = require("./said.js");\nconst { word } = require("../data.json");\nprocess.stdout.write(said + word);\n',
	);
	writeIn(at, LIB, 'module.exports = { said: "one" };\n');
	writeIn(at, DATA, '{ "word": "" }\n');
	writeIn(at, "README.md", "one\n");
	gitIn(at, "add", "-A");
	gitIn(at, "commit", "-q", "-m", "measured");
});

let dir: string;
beforeEach(() => {
	dir = mkScratchDir("census-commit-test-");
	measured.instantiate(dir);
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const shaOf = (rev: string) => gitIn(dir, "rev-parse", rev).trim();

const commitAll = (message: string) => {
	gitIn(dir, "add", "-A");
	gitIn(dir, "commit", "-q", "-m", message);
};

const commitFile = (file: string, body: string) => {
	writeIn(dir, file, body);
	commitAll(file);
};

const say = (text: string) =>
	commitFile(LIB, `module.exports = { said: ${JSON.stringify(text)} };\n`);

const putWord = (word: string, more = {}) =>
	commitFile(DATA, `${JSON.stringify({ word, ...more })}\n`);

const anchorRow = (payloads: unknown = PAYLOADS) => {
	const tip = readSnapshot(dir, "HEAD");
	return {
		digest: digestAt(tip, GUARD) ?? "",
		ownDigest: ownDigestAt(tip, GUARD) ?? "",
		anchoredAt: shaOf("HEAD"),
		payloads,
	};
};

type Row = ReturnType<typeof anchorRow>;

const buildCensus = (row: Row) => ({ guards: { [GUARD]: row }, reads: [] });

const buildHeadCommit = (): Commit => ({
	rev: "HEAD",
	files: gitIn(dir, "diff", "--name-only", "HEAD^", "HEAD")
		.split("\n")
		.filter(Boolean),
});

const owesAtHead = (row: Row, ceiling: GitCeiling = NO_CEILING) =>
	readCommitOwes(dir, buildHeadCommit(), buildCensus(row), ceiling);

const reachAtHead = (row: Row) =>
	readReach(dir, buildHeadCommit(), buildCensus(row), NO_CEILING);

const quietAtHead = (row: Row) => {
	const reach = reachAtHead(row);
	prefetchCommits([reach]);
	const rows = [...classifyReach(reach, { [GUARD]: row })];
	return settleQuietMoves(dir, reach, rows, NO_CEILING);
};

describe("readReach (#8299)", () => {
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

describe("what a commit owes the census (#8299)", () => {
	it("owes a fresh row whose outcome it moved", () => {
		const row = anchorRow();
		say("");
		const owes = owesAtHead(row);
		expect(Object.keys(owes.guards)).toEqual([GUARD]);
		expect(owes.recheckMoved[GUARD]?.why).toBe("outcome-moved");
		expect(owes.staleBefore).toEqual([]);
	});

	it("owes nothing for a row it only reworded through a library", () => {
		const row = anchorRow();
		say("two");
		const owes = owesAtHead(row);
		expect(owes.guards).toEqual({});
		expect(Object.keys(owes.reworded)).toEqual([GUARD]);
	});

	it("owes nothing for a row that prints as it did", () => {
		const row = anchorRow();
		commitFile(LIB, 'module.exports = { said: ["one"].join("") };\n');
		const owes = owesAtHead(row);
		expect(owes.guards).toEqual({});
		expect(owes.replayed).toEqual([GUARD]);
	});

	it("owes nothing for a row already owed at its parent that it moved no further (#8297)", () => {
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

	it("owes nothing at a merge for a row a merged branch moved (#8179)", () => {
		const row = anchorRow();
		const main = gitIn(dir, "branch", "--show-current").trim();
		gitIn(dir, "checkout", "-q", "-b", "side");
		say("");
		gitIn(dir, "checkout", "-q", main);
		commitFile("README.md", "two\n");
		gitIn(dir, "merge", "-q", "--no-edit", "side");
		const owes = owesAtHead(row);
		expect(owes.isMerge).toBe(true);
		expect(owes.guards).toEqual({});
		expect(owes.staleBefore).toEqual([GUARD]);
	});

	it("names a reached row unclassified where the ceiling passes before its digest is read (#7886)", () => {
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

describe("what a commit moved from its parent (#8299)", () => {
	it("charges a quiet move to the commit that made it, and not to a later one", () => {
		say("");
		const row = anchorRow();
		putWord("!");
		expect(quietAtHead(row)[GUARD]?.why).toBe("outcome-moved");
		putWord("!", { other: 1 });
		expect(quietAtHead(row)[GUARD]?.why).toBe("unchanged");
	});

	it("holds a payload fault until the row is settled", () => {
		const row = anchorRow();
		putWord("!");
		const reach = reachAtHead(row);
		const broken = { [GUARD]: { ...row, payloads: [{ name: 1 }] } };
		const rows = [...classifyReach(reach, broken)];
		expect(rows.map(({ move }) => move)).toEqual(["fault"]);
		expect(settleQuietMoves(dir, reach, [], NO_CEILING)).toEqual({});
		expect(() => settleQuietMoves(dir, reach, rows, NO_CEILING)).toThrow(
			rows[0]?.fault,
		);
	});
});
