// @vitest-environment node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { initGitRepo, mkScratchDir } from "./lib/git-fixture.ts";
import { keptSpawn } from "./lib/kept-spawn.js";
import { buildEntry, type Row, writeRegister } from "./lib/rulings-testkit.ts";

const SCRIPT = path.join(__dirname, "rulings-review.mts");

let dir: string;
beforeEach(() => {
	dir = fs.realpathSync(mkScratchDir("rulings-review-"));
	initGitRepo(dir, path.join(dir, ".git", "no-hooks"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const git = (...a: string[]) =>
	execFileSync("git", a, { cwd: dir, encoding: "utf8" }).trim();

const seed = (entries: Row[]) => {
	writeRegister(dir, entries);
	fs.writeFileSync(path.join(dir, "guide.html"), "<p>no arch</p>\n");
	fs.writeFileSync(path.join(dir, "other.md"), "x\n");
	git("add", "-A");
	git("commit", "-qm", "seed");
	return git("rev-parse", "HEAD");
};

const review = (args: string[]) =>
	keptSpawn("boundary").spawnSync(process.execPath, [SCRIPT, ...args], {
		cwd: dir,
		encoding: "utf8",
		env: { ...process.env, CLAUDE_PROJECT_DIR: dir },
	});

describe("the entries handed to the Spec-axis reviewer (#7736)", () => {
	it("hands over each entry governing a path the diff touches, and each a trailer names", () => {
		const base = seed([
			buildEntry("R1", {
				governs: ["guide.html"],
				statement: 'Lying-down moves say "low back stays down, no arch".',
			}),
			buildEntry("R2", { keys: [] }),
			buildEntry("R3", { governs: ["elsewhere.md"] }),
		]);
		fs.writeFileSync(path.join(dir, "guide.html"), "<p>body straight</p>\n");
		git("add", "-A");
		git("commit", "-qm", "Rebuild the card\n\nRulings: R1, R2");
		const r = review([base]);
		expect(r.status).toBe(0);
		expect(r.stdout).toContain(
			'R1 (binding; governs: guide.html) — "Lying-down moves say "low back stays down, no arch"."',
		);
		expect(r.stdout).toContain("R2 (binding) —");
		expect(r.stdout).not.toContain("R3");
	});

	it("reads an uncommitted tree against the start point, before the commit exists", () => {
		const base = seed([buildEntry("R1", { governs: ["guide.html"] })]);
		fs.writeFileSync(path.join(dir, "guide.html"), "<p>changed</p>\n");
		git("add", "guide.html");
		const tree = git("write-tree");
		const r = review([base, tree]);
		expect(r.stdout).toContain("R1 (binding; governs: guide.html)");
		const draft = path.join(dir, "draft.md");
		fs.writeFileSync(draft, "Edit\n\nStands: R5-1 — a rename\n");
		expect(review([base, tree, "--message", draft]).stdout).toContain(
			"R5-1 still stands: a rename",
		);
	});

	it("names a departure from an entry's means as one (#8143)", () => {
		const base = seed([
			buildEntry("R1", {
				governs: ["guide.html"],
				wordsKind: "accepted-option",
				pick: "recommended",
			}),
		]);
		fs.writeFileSync(path.join(dir, "guide.html"), "<p>changed</p>\n");
		git("add", "-A");
		git(
			"commit",
			"-qm",
			"Edit\n\nRulings: R1 departed from its means — modified: a list keeps the goal",
		);
		expect(review([base]).stdout).toContain(
			"Departs from the means of R1 (modified): a list keeps the goal",
		);
	});

	it("lists each Stands: line in range, a delegated decision's and an inert register's included (#8464)", () => {
		const commitStands = () => {
			fs.appendFileSync(path.join(dir, "other.md"), "y\n");
			git("add", "-A");
			git("commit", "-qm", "Edit\n\nStands: R5-1 — a rename");
		};
		const range = seed([buildEntry("R1", { governs: ["guide.html"] })]);
		commitStands();
		const listed = review([range]).stdout;
		expect(listed).toContain("No rulings-register entry governs");
		expect(listed).toContain("R5-1 still stands: a rename");
		const inert = seed([]);
		commitStands();
		const r = review([inert]).stdout;
		expect(r).toContain("holds no in-force entry");
		expect(r.match(/still stands/g)).toHaveLength(1);
	});

	it("reads each commit message alone, so one's unclosed fence hides no other's lines (#8660)", () => {
		const base = seed([buildEntry("R1", { governs: ["guide.html"] })]);
		for (const message of [
			"Edit\n\nRulings: R1\nStands: R5-1 — a rename",
			"Quote\n\n```\nan unclosed fence",
		])
			git("commit", "-q", "--allow-empty", "-m", message);
		const r = review([base]);
		expect(r.stdout).toContain("R5-1 still stands: a rename");
		expect(r.stdout).toContain("R1 (binding");
	});

	it("says there is nothing to check where nothing governs the diff", () => {
		const base = seed([buildEntry("R1", { governs: ["guide.html"] })]);
		fs.writeFileSync(path.join(dir, "other.md"), "y\n");
		git("add", "-A");
		git("commit", "-qm", "Edit other");
		expect(review([base]).stdout).toContain(
			"No rulings-register entry governs the paths this diff touches",
		);
	});

	it("says the register is inert where it holds no in-force entry", () => {
		const base = seed([]);
		expect(review([base]).stdout).toContain("holds no in-force entry");
	});
});
