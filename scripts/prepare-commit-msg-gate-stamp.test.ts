// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	attempt,
	diverge,
	probe,
	sideBranch,
	temps,
} from "./lib/prepare-commit-msg-gate-testkit.ts";

const STAMP = "wfc-precommit-stamp";

describe("the stand-down stamp", () => {
	it("makes an ordinary `git commit` run the gate stack exactly once", () => {
		const p = probe();
		fs.writeFileSync(path.join(p.root, "b.txt"), "b\n");
		p.git("add", "--", "b.txt");
		p.reset();

		expect(attempt(p.root, "commit", "-m", "b").code).toBe(0);
		expect(p.fired()).toEqual(["pre-commit"]);
	});

	it("makes an ordinary `git merge` run it exactly once too", () => {
		const p = probe();
		sideBranch(p, "side", { "side.txt": "side\n" });
		diverge(p);
		p.reset();

		expect(attempt(p.root, "merge", "side", "-m", "merged").code).toBe(0);
		expect(p.fired()).toEqual(["pre-commit"]);
	});

	it("is consumed on read, so it stands down one commit and no more", () => {
		const p = probe();
		fs.writeFileSync(path.join(p.root, "b.txt"), "b\n");
		p.git("add", "--", "b.txt");
		expect(attempt(p.root, "commit", "-m", "b").code).toBe(0);
		expect(fs.existsSync(path.join(p.gitDir(), STAMP))).toBe(false);

		p.precommitExits(1);
		p.reset();
		const r = attempt(
			p.root,
			"commit",
			"--no-verify",
			"--allow-empty",
			"-m",
			"e",
		);
		expect(r.code).not.toBe(0);
		expect(p.fired()).toEqual(["pre-commit"]);
	});

	it("does not stand down when its tree no longer matches the index", () => {
		const p = probe();
		fs.writeFileSync(path.join(p.root, "b.txt"), "b\n");
		p.git("add", "--", "b.txt");
		p.precommitExits(1);
		fs.writeFileSync(path.join(p.gitDir(), STAMP), `${"0".repeat(40)}\n`);
		p.reset();

		const r = attempt(p.root, "commit", "--no-verify", "-m", "b");
		expect(r.code).not.toBe(0);
		expect(p.fired()).toEqual(["pre-commit"]);
	});

	it("stands down on a stamp that DOES match, which is the paired positive", () => {
		const p = probe();
		fs.writeFileSync(path.join(p.root, "b.txt"), "b\n");
		p.git("add", "--", "b.txt");
		const tree = execFileSync("git", ["write-tree"], {
			cwd: p.root,
			encoding: "utf8",
		}).trim();
		p.precommitExits(1);
		fs.writeFileSync(path.join(p.gitDir(), STAMP), `${tree}\n`);
		p.reset();

		expect(attempt(p.root, "commit", "--no-verify", "-m", "b").code).toBe(0);
		expect(p.fired()).toEqual([]);
	});

	it("is not readable from a sibling worktree", () => {
		const p = probe();
		const wt = `${p.root}-wt`;
		temps.push(wt);
		p.git("worktree", "add", "-q", "-b", "wt-branch", wt);

		fs.writeFileSync(path.join(wt, "b.txt"), "b\n");
		execFileSync("git", ["add", "--", "b.txt"], { cwd: wt });
		const tree = execFileSync("git", ["write-tree"], {
			cwd: wt,
			encoding: "utf8",
		}).trim();
		p.precommitExits(1);

		fs.writeFileSync(path.join(p.gitDir(), STAMP), `${tree}\n`);
		p.reset();
		expect(attempt(wt, "commit", "--no-verify", "-m", "b").code).not.toBe(0);
		expect(p.fired()).toEqual(["pre-commit"]);

		fs.writeFileSync(path.join(p.gitDir(wt), STAMP), `${tree}\n`);
		p.reset();
		expect(attempt(wt, "commit", "--no-verify", "-m", "b").code).toBe(0);
		expect(p.fired()).toEqual([]);
		p.git("worktree", "remove", "--force", wt);
	});

	it("is written by .husky/pre-commit only on its own exit 0", () => {
		const p = probe();
		fs.writeFileSync(path.join(p.root, "b.txt"), "b\n");
		p.git("add", "--", "b.txt");
		p.precommitExits(1);
		attempt(p.root, "commit", "-m", "b");
		expect(fs.existsSync(path.join(p.gitDir(), STAMP))).toBe(false);
	});
});
