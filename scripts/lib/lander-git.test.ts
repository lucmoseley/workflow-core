// @vitest-environment node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defineTemplate } from "./git-fixture.ts";
import { parseGateRefusal, withThrowawayTree } from "./lander-git.js";

const rules = (n: number) =>
	Array.from({ length: n }, (_, i) => `  rule:  docs/x.md:${i}  **Rule ${i}**`);

it("keeps a refusal shorter than its tail whole, colour stripped and blank lines dropped", () => {
	expect(
		parseGateRefusal(
			"OK: a linked worktree\n\n\u001b[31mSTALE-PROSE\u001b[0m gated.txt  \nrun: re-anchor\n",
		),
	).toBe("OK: a linked worktree\nSTALE-PROSE gated.txt\nrun: re-anchor");
});

it("keeps every row a merge did not carry and its reason, however far from the end, marking each run of lines left out", () => {
	const said = parseGateRefusal(
		[
			"OK: a linked worktree",
			"STALE-PROSE  scripts/a.js",
			...rules(30),
			"no row carried across this merge: the anchors file conflicts.",
			"not carried scripts/a.js — both sides changed scripts/lib/x.js.",
			"not carried scripts/b.js — it is not fresh on HEAD.",
			"carried scripts/c.js across the merge, anchored 0123: each side changed different files of its closure (#4514).",
			...rules(50),
			"FAIL: 2 fault(s) this commit adds",
		].join("\n"),
	).split("\n");

	expect(said.slice(0, 6)).toEqual([
		"[…]",
		"no row carried across this merge: the anchors file conflicts.",
		"not carried scripts/a.js — both sides changed scripts/lib/x.js.",
		"not carried scripts/b.js — it is not fresh on HEAD.",
		"[…]",
		"  rule:  docs/x.md:11  **Rule 11**",
	]);
	expect(said).toHaveLength(5 + 40);
	expect(said.at(-1)).toBe("FAIL: 2 fault(s) this commit adds");
});

it("keeps each fault a commit adds, under the line that opens their list, and an earlier gate's FAIL", () => {
	const said = parseGateRefusal(
		[
			"FAIL: an earlier gate's verdict",
			"The fault(s) below are NOT in HEAD — this commit adds them:",
			"  findings: scripts/a.js — the guard changed since the last review",
			"  HEAD had 3, so this commit adds 1.",
			"This commit leaves the guard-registry anchor(s) above expired (#2617).",
			...rules(45),
		].join("\n"),
	).split("\n");

	expect(said.slice(0, 5)).toEqual([
		"FAIL: an earlier gate's verdict",
		"The fault(s) below are NOT in HEAD — this commit adds them:",
		"  findings: scripts/a.js — the guard changed since the last review",
		"  HEAD had 3, so this commit adds 1.",
		"[…]",
	]);
});

it("cuts a verdict line ahead of the tail to 300 characters, and leaves the tail's lines whole", () => {
	const long = `not carried scripts/a.js — ${"x".repeat(400)}`;
	const said = parseGateRefusal([long, ...rules(40), long].join("\n")).split(
		"\n",
	);

	expect(said[0]).toBe(`${long.slice(0, 299)}…`);
	expect(said.at(-1)).toBe(long);
});

it("cuts the tail's lines too where the whole passes 50,000 characters, and the text there where it still does, so an issue body holds it", () => {
	const wide = `  findings: scripts/a.js — ${"x".repeat(4500)}`;
	const tail = parseGateRefusal(new Array(40).fill(wide).join("\n")).split(
		"\n",
	);
	const rows = Array.from(
		{ length: 400 },
		(_, i) => `not carried scripts/${i}.js — ${"x".repeat(400)}`,
	);
	const many = parseGateRefusal([...rows, ...rules(40)].join("\n"));

	expect(tail).toHaveLength(40);
	expect(tail[0]).toBe(`${wide.slice(0, 299)}…`);
	expect(many.length).toBeLessThan(50_010);
	expect(many.startsWith("not carried scripts/0.js — ")).toBe(true);
	expect(many.endsWith("\n[…]")).toBe(true);
});

const repo = defineTemplate((dir) => {
	const git = (...args: string[]) =>
		execFileSync(
			"git",
			["-c", "user.email=t@t", "-c", "user.name=t", ...args],
			{
				cwd: dir,
			},
		);
	git("init", "-q");
	git("commit", "-q", "--allow-empty", "-m", "first");
});

describe("a throwaway tree's `worktree add` (#8646)", () => {
	let tmp: string;
	let temp: string;
	const at = (tip: string) =>
		withThrowawayTree(
			path.join(tmp, "repo"),
			tip,
			{ program: "queue-lander", use: "merge" },
			(dir) => fs.existsSync(path.join(dir, ".git")),
		);

	beforeEach(() => {
		tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lander-add-"));
		temp = path.join(tmp, "temp");
		fs.mkdirSync(temp);
		repo.instantiate(path.join(tmp, "repo"));
		vi.stubEnv("TMPDIR", temp);
	});

	afterEach(() => {
		vi.unstubAllEnvs();
		fs.rmSync(tmp, { recursive: true, force: true });
	});

	it("hands `use` a standing tree, and leaves no folder behind", () => {
		expect(at("HEAD")).toBe(true);
		expect(fs.readdirSync(temp)).toEqual([]);
	});

	it("leaves no folder behind when the add fails", () => {
		expect(() => at("no-such-commit")).toThrow("no-such-commit");
		expect(fs.readdirSync(temp)).toEqual([]);
	});
});
