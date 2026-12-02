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
import { isAncestor, isTwinnedOn } from "./lander-git.js";

const run = (at: string, ...args: string[]) =>
	execFileSync("git", args, { cwd: at, encoding: "utf8" }).trim();
const commit = (at: string, file: string) => {
	writeFileSync(path.join(at, file), `${file}\n`);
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
