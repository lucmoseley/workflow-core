// @vitest-environment node
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { isAncestor, isTwinnedOn } from "./lander-git.js";

let root = "";
const git = (...args: string[]) =>
	execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
const commit = (file: string, text: string) => {
	writeFileSync(path.join(root, file), text);
	git("add", file);
	git("commit", "-qm", `write ${file}`);
	return git("rev-parse", "HEAD");
};

beforeEach(() => {
	root = mkdtempSync(path.join(tmpdir(), "twins-"));
	git("init", "-q", "-b", "main");
	git("config", "user.email", "t@example.invalid");
	git("config", "user.name", "t");
	git("config", "commit.gpgsign", "false");
	commit("base.txt", "base\n");
	git("checkout", "-qb", "dropped");
	commit("a.txt", "a\n");
	commit("b.txt", "b\n");
	git("checkout", "-q", "main");
	commit("other.txt", "other\n");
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

it("reads a drop holding only a merge commit as not twinned, since git cherry marks no commit of it", () => {
	git("checkout", "-qb", "merged", "main~1");
	git("merge", "-q", "--no-ff", "-m", "merge main", "main");
	git("checkout", "-q", "main");

	expect(isAncestor(root, "merged", "main")).toBe(false);
	expect(isTwinnedOn(root, "merged", "main")).toBe(false);
});
