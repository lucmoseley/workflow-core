// @vitest-environment node
import { execFileSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
	defineTemplate,
	identityRepoTemplate,
	mkScratchDir,
} from "./git-fixture.ts";
import {
	isAbsorbedOn,
	isAncestor,
	isTwinnedOn,
	readCodeDiffId,
	relandedBy,
	relandsGraph,
} from "./lander-git.js";
import { queueGit } from "./queue-lander-adapters.js";

const run = (at: string, ...args: string[]) =>
	execFileSync("git", args, { cwd: at, encoding: "utf8" }).trim();
const commit = (
	at: string,
	file: string,
	text: string | Buffer = `${file}\n`,
) => {
	writeFileSync(path.join(at, file), text);
	run(at, "add", file);
	run(at, "commit", "-qm", `write ${file}`);
};

const forked = defineTemplate((at) => {
	identityRepoTemplate(at);
	commit(at, "base.txt");
	run(at, "checkout", "-qb", "dropped");
	commit(at, "a.txt");
	commit(at, "b.txt");
	run(at, "checkout", "-q", "main");
	commit(at, "other.txt");
});

let root = "";
const git = (...args: string[]) => run(root, ...args);
const relanded = (sha: string) =>
	relandedBy(root, relandsGraph(root, "main"), sha);

beforeEach(() => {
	root = forked.instantiate(mkScratchDir("twins-"));
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

it("reads a drop as twinned once each of its commits is cherry-picked onto main under another sha", () => {
	git("cherry-pick", "main..dropped");

	expect(isAncestor(root, "dropped", "main")).toBe(false);
	expect(isTwinnedOn(root, "dropped", "main")).toBe(true);
});

it("reads a drop as not twinned while one of its commits has no twin on main", () => {
	git("cherry-pick", "dropped~1");

	expect(isTwinnedOn(root, "dropped", "main")).toBe(false);
});

it("reads a drop as twinned past a merge of main it carries, judging only its own commits", () => {
	git("checkout", "-q", "dropped");
	git("merge", "-q", "--no-ff", "-m", "merge main", "main");
	git("checkout", "-q", "main");
	git("cherry-pick", "dropped^2..dropped^1");

	expect(isTwinnedOn(root, "dropped", "main")).toBe(true);
});

it("reads a drop holding only a merge commit as not twinned, since git cherry marks no commit of it (#6054)", () => {
	git("checkout", "-qb", "merged", "main~1");
	git("merge", "-q", "--no-ff", "-m", "merge main", "main");
	git("checkout", "-q", "main");

	expect(isAncestor(root, "merged", "main")).toBe(false);
	expect(isTwinnedOn(root, "merged", "main")).toBe(false);
});

const derived = new Set(["derived.json"]);
const reland = () => {
	git("checkout", "-q", "dropped", "--", "a.txt", "b.txt");
	git("commit", "-qm", "Re-land the dropped work under one new subject");
};

it("reads a drop as absorbed once its change reaches main squashed into another commit, which git cherry misses (#6669)", () => {
	reland();

	expect(isTwinnedOn(root, "dropped", "main")).toBe(false);
	expect(isAbsorbedOn(root, "dropped", "main", derived)).toBe(true);
	expect(queueGit(root).carriageOf("dropped", "main")).toBe(
		"merging the dropped tip there changes only derived files",
	);
});

it("reads a drop as absorbed when merging it onto main moves only a derived file (#6669)", () => {
	git("checkout", "-q", "dropped");
	commit(root, "derived.json");
	git("checkout", "-q", "main");
	reland();

	expect(isAbsorbedOn(root, "dropped", "main", derived)).toBe(true);
	expect(isAbsorbedOn(root, "dropped", "main", new Set())).toBe(false);
});

it("reads a drop as not absorbed while part of its change is missing from main", () => {
	git("checkout", "-q", "dropped", "--", "a.txt");
	git("commit", "-qm", "Land half the dropped work");

	expect(isAbsorbedOn(root, "dropped", "main", derived)).toBe(false);
	expect(queueGit(root).carriageOf("dropped", "main")).toBeNull();
});

it("reads a drop as not absorbed when merging it onto main conflicts", () => {
	commit(root, "a.txt", "main's own a\n");

	expect(isAbsorbedOn(root, "dropped", "main", derived)).toBe(false);
});

it("reads a drop as absorbed when its merge onto main conflicts only in a derived file (#6669)", () => {
	git("checkout", "-q", "dropped");
	commit(root, "derived.json", "dropped's rows\n");
	git("checkout", "-q", "main");
	reland();
	commit(root, "derived.json", "main's rows\n");

	expect(isAbsorbedOn(root, "dropped", "main", derived)).toBe(true);
	expect(isAbsorbedOn(root, "dropped", "main", new Set())).toBe(false);
});

it("reads a drop as not absorbed when it deletes a file main went on to edit, though the merged tree keeps main's copy", () => {
	git("checkout", "-q", "dropped");
	git("rm", "-q", "base.txt");
	git("commit", "-qm", "Delete base");
	git("checkout", "-q", "main");
	reland();
	commit(root, "base.txt", "main's edit\n");

	expect(isAbsorbedOn(root, "dropped", "main", derived)).toBe(false);
});

const relandChanged = (message: string) => {
	git("checkout", "-q", "dropped", "--", "a.txt");
	writeFileSync(path.join(root, "b.txt"), "b, changed on re-landing\n");
	git("add", "b.txt");
	git("commit", "-qm", `Re-land the dropped work, changed\n\n${message}`);
};
const tip = () => git("rev-parse", "dropped");

const rebuild = (code: string | Buffer, derivedText?: string) => {
	git("checkout", "-qb", "rebuilt", "main");
	commit(root, "a.txt");
	commit(root, "b.txt", code);
	if (derivedText !== undefined) commit(root, "derived.json", derivedText);
	git("checkout", "-q", "main");
};

it("gives a drop rebuilt from a later main the code diff id of the first, though their derived files differ (#7330)", () => {
	git("checkout", "-q", "dropped");
	commit(root, "derived.json", "first\n");
	git("checkout", "-q", "main");
	rebuild("b.txt\n", "second\n");

	const first = readCodeDiffId(root, "dropped", "main", derived);
	expect(first).toMatch(/^[0-9a-f]{40}$/);
	expect(readCodeDiffId(root, "rebuilt", "main", derived)).toBe(first);
});

it("gives the lander's own reader one code diff id for a drop and its rebuild (#7330)", () => {
	rebuild("b.txt\n");

	const id = queueGit(root).codeDiffId("dropped", "main");
	expect(id).toMatch(/^[0-9a-f]{40}$/);
	expect(queueGit(root).codeDiffId("rebuilt", "main")).toBe(id);
});

it("gives drops whose code differs different code diff ids (#7330)", () => {
	rebuild("b changed\n");

	expect(readCodeDiffId(root, "rebuilt", "main", derived)).not.toBe(
		readCodeDiffId(root, "dropped", "main", derived),
	);
});

it("gives drops whose binary files differ different code diff ids (#7330)", () => {
	git("checkout", "-q", "dropped");
	commit(root, "b.txt", Buffer.from([0, 1, 2, 3]));
	git("checkout", "-q", "main");
	rebuild(Buffer.from([0, 1, 2, 4]));

	expect(readCodeDiffId(root, "rebuilt", "main", derived)).not.toBe(
		readCodeDiffId(root, "dropped", "main", derived),
	);
});

it("gives a drop changing only derived files no code diff id (#7330)", () => {
	git("checkout", "-qb", "derived-only", "main");
	commit(root, "derived.json");

	expect(readCodeDiffId(root, "derived-only", "main", derived)).toBeNull();
});

it("gives a sha git cannot find no code diff id (#7330)", () => {
	expect(readCodeDiffId(root, "f".repeat(40), "main", derived)).toBeNull();
});

it("gives a drop sharing no history with main no code diff id (#7330)", () => {
	git("checkout", "-q", "--orphan", "unrelated");
	git("rm", "-rqf", ".");
	commit(root, "a.txt");
	git("checkout", "-q", "main");

	expect(readCodeDiffId(root, "unrelated", "main", derived)).toBeNull();
});

it("reads a drop re-landed with changes as landed once a commit on main names its tip in a Relands line, naming that commit (#6879, #6908)", () => {
	relandChanged(`Relands: ${tip().slice(0, 9)}`);

	expect(isTwinnedOn(root, "dropped", "main")).toBe(false);
	expect(isAbsorbedOn(root, "dropped", "main", derived)).toBe(false);
	expect(queueGit(root).carriageOf("dropped", "main")).toBe(
		`a Relands line in ${git("rev-parse", "main")} names the dropped tip`,
	);
});

it.each([
	["the full sha", () => `Relands: ${tip()}`, true],
	["the sha in upper case", () => `Relands: ${tip().toUpperCase()}`, true],
	["a lower-case key", () => `relands: ${tip()}`, true],
	[
		"two lines, the second naming the tip",
		() => `Relands: ${git("rev-parse", "dropped~1")}\nRelands: ${tip()}`,
		true,
	],
	[
		"a paragraph above the co-author block",
		() => `Relands: ${tip()}\n\nCo-Authored-By: A <a@example.com>`,
		true,
	],
	["prose after the sha", () => `Relands: ${tip()}, the dropped tip`, true],
	["the sha in backticks", () => `Relands: \`${tip()}\``, true],
	["another commit", () => `Relands: ${git("rev-parse", "dropped~1")}`, false],
	[
		"a prefix too short to name one commit",
		() => `Relands: ${tip().slice(0, 4)}`,
		false,
	],
	["the sha mid-line, not opening it", () => `It relands: ${tip()}`, false],
])("reads a Relands line naming %s as %s", (_, message, landed) => {
	relandChanged(message());

	expect(relanded("dropped") !== null).toBe(landed);
});

it("reads a Relands line on a merge commit main took as naming the drop", () => {
	git("checkout", "-qb", "side");
	commit(root, "side.txt");
	git("checkout", "-q", "main");
	git(
		"merge",
		"-q",
		"--no-ff",
		"-m",
		`Merge side\n\nRelands: ${tip()}`,
		"side",
	);

	expect(relanded("dropped")).toEqual({
		named: tip(),
		by: git("rev-parse", "main"),
		direct: true,
	});
});

const relandOn = (branch: string, text: string, relands: string) => {
	git("checkout", "-qb", branch, "main");
	writeFileSync(path.join(root, "b.txt"), `${text}\n`);
	git("add", "b.txt");
	git("commit", "-qm", `Re-land as ${branch}\n\nRelands: ${relands}`);
	git("checkout", "-q", "main");
	return git("rev-parse", branch);
};

it("reads every drop of a three-drop chain as carried by the live queue ref that re-lands its last drop (#7117)", () => {
	const first = tip();
	const second = relandOn("second", "b, second try", first);
	git("checkout", "-qb", "third", "second");
	commit(root, "c.txt");
	git("checkout", "-q", "main");
	const third = git("rev-parse", "third");
	const queue = relandOn("queue", "b, third try", third);

	const { carriageOf } = queueGit(root);
	expect(carriageOf(third, "queue")).toBe(
		`a Relands line in ${queue} names the dropped tip`,
	);
	expect(carriageOf(second, "queue")).toBe(
		`a Relands line in ${queue} names ${third}, a re-land carrying the dropped tip`,
	);
	expect(carriageOf(first, "queue")).toBe(
		`a Relands line in ${queue} names ${third}, a re-land carrying the dropped tip`,
	);
});

it("reads a drop as landed once main re-lands a dropped re-land of it, a chain one Relands hop misses (#6909)", () => {
	const first = tip();
	const second = relandOn("second", "b, second try", first);
	const landed = relandOn("landed", "b, landed try", second);
	git("merge", "-q", "--ff-only", "landed");

	expect(relanded(first)).toEqual({
		named: second,
		by: landed,
		direct: false,
	});
});

it("reads no carriage where a chain's Relands lines name only commits that do not hold the tip, or that git cannot find", () => {
	const unrelated = relandOn("unrelated", "b, other work", "0".repeat(40));
	relandOn("landed", "b, landed try", unrelated);
	git("merge", "-q", "--ff-only", "landed");

	expect(relanded("dropped")).toBeNull();
});
