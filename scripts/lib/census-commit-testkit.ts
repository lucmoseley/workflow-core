import fs from "node:fs";
import { afterEach, beforeEach } from "vitest";
import { readCommitOwes } from "./census-commit.mts";
import { digestAt, ownDigestAt, readSnapshot } from "./census-digest.js";
import type { GitCeiling } from "./git-ceiling.js";
import { NO_CEILING } from "./git-ceiling.js";
import {
	defineTemplate,
	identityRepoTemplate,
	mkScratchDir,
} from "./git-fixture.ts";
import { gitIn, openMergeIn, writeIn } from "./repo-tree-testkit.ts";

// code-edges loads: ./census-digest.js

export const GUARD = "scripts/lib/says.js";

export const LIB = "scripts/lib/said.js";

export const DATA = "scripts/data.json";

export const PAYLOADS = [{ name: "says", argv: ["node", GUARD], stdin: "" }];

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

export let dir: string;

const shaOf = (rev: string) => gitIn(dir, "rev-parse", rev).trim();

export const commitAll = (message: string) => {
	gitIn(dir, "add", "-A");
	gitIn(dir, "commit", "-q", "-m", message);
};

export const commitFile = (file: string, body: string) => {
	writeIn(dir, file, body);
	commitAll(file);
};

export const say = (text: string) =>
	commitFile(LIB, `module.exports = { said: ${JSON.stringify(text)} };\n`);

export const putWord = (word: string, more = {}) =>
	commitFile(DATA, `${JSON.stringify({ word, ...more })}\n`);

export const anchorRow = (payloads: unknown = PAYLOADS) => {
	const tip = readSnapshot(dir, "HEAD");
	return {
		digest: digestAt(tip, GUARD) ?? "",
		ownDigest: ownDigestAt(tip, GUARD) ?? "",
		anchoredAt: shaOf("HEAD"),
		payloads,
	};
};

export type Row = ReturnType<typeof anchorRow>;

export const buildCensus = (row: Row) => ({
	guards: { [GUARD]: row },
	reads: [],
});

export const buildHeadCommit = () => ({
	rev: "HEAD",
	files: gitIn(dir, "diff", "--name-only", "HEAD^", "HEAD")
		.split("\n")
		.filter(Boolean),
	parents: undefined,
});

export const owesAtHead = (row: Row, ceiling: GitCeiling = NO_CEILING) =>
	readCommitOwes(dir, buildHeadCommit(), buildCensus(row), ceiling);

export const openMerge = (
	onSide: () => void,
	onMain = () => commitFile("README.md", "two\n"),
) => openMergeIn(dir, { onSide, onMain });

export function setUpMeasuredRepo(): void {
	beforeEach(() => {
		dir = mkScratchDir("census-commit-test-");
		measured.instantiate(dir);
	});
	afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
}
