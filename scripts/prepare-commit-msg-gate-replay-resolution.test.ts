// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	attempt,
	gitLog,
	HAS_GITLEAKS,
	type Probe,
	probe,
	readBaseBranch,
	SCAN,
	SECRET,
} from "./lib/prepare-commit-msg-gate-testkit.ts";

describe("the replay path: cherry-pick, rebase and rebase --continue", () => {
	function conflictingBranches(p: Probe): string {
		fs.writeFileSync(path.join(p.root, "f.txt"), "base\n");
		p.git("add", "--", "f.txt");
		p.git("commit", "-qm", "f");
		const base = readBaseBranch(p);
		p.git("checkout", "-q", "-b", "side");
		fs.writeFileSync(path.join(p.root, "f.txt"), "side\n");
		p.git("commit", "-qm", "side", "--", "f.txt");
		p.git("checkout", "-q", base);
		fs.writeFileSync(path.join(p.root, "f.txt"), "main\n");
		p.git("commit", "-qm", "main", "--", "f.txt");
		return base;
	}

	function conflictedRebase(p: Probe): void {
		const base = conflictingBranches(p);
		p.git("checkout", "-q", "side");
		expect(attempt(p.root, "rebase", base).code).not.toBe(0);
	}

	it.skipIf(!HAS_GITLEAKS)(
		"aborts a `git rebase --continue` resolution carrying a secret",
		() => {
			const p = probe();
			conflictedRebase(p);
			p.precommitExits(1);
			p.reset();
			fs.writeFileSync(path.join(p.root, "f.txt"), `${SECRET}\n`);
			p.git("add", "--", "f.txt");

			const r = attempt(p.root, "rebase", "--continue");
			expect(r.code).not.toBe(0);
			expect(r.output).toContain("git rebase --abort");
			expect(p.fired()).toEqual([]);
			expect(gitLog(p, "-p", "--all")).not.toContain(SECRET);
			expect(fs.readFileSync(path.join(p.root, "f.txt"), "utf8")).toContain(
				SECRET,
			);
			expect(fs.existsSync(path.join(p.gitDir(), "rebase-merge"))).toBe(true);
		},
	);

	it.skipIf(!HAS_GITLEAKS)(
		"lets a clean `git rebase --continue` through",
		() => {
			const p = probe();
			conflictedRebase(p);
			p.precommitExits(1);
			p.reset();
			fs.writeFileSync(path.join(p.root, "f.txt"), "resolved\n");
			p.git("add", "--", "f.txt");

			expect(attempt(p.root, "rebase", "--continue").code).toBe(0);
			expect(p.fired()).toEqual([]);
			expect(fs.existsSync(path.join(p.gitDir(), "rebase-merge"))).toBe(false);
		},
	);

	it.skipIf(!HAS_GITLEAKS)(
		"aborts a cherry-pick conflict resolution carrying a secret",
		() => {
			const p = probe();
			conflictingBranches(p);
			expect(attempt(p.root, "cherry-pick", "side").code).not.toBe(0);
			p.precommitBody(`${SCAN} || exit 1\n`);
			fs.writeFileSync(path.join(p.root, "f.txt"), `${SECRET}\n`);
			p.git("add", "--", "f.txt");
			const before = gitLog(p, "--format=%H", "-1").trim();

			expect(attempt(p.root, "cherry-pick", "--continue").code).not.toBe(0);
			expect(gitLog(p, "--format=%H", "-1").trim()).toBe(before);
			expect(gitLog(p, "-p", "HEAD")).not.toContain(SECRET);
		},
	);

	it("runs the WHOLE stack on a cherry-pick conflict resolution", () => {
		const p = probe();
		const base = conflictingBranches(p);
		expect(base).toBeTruthy();
		expect(attempt(p.root, "cherry-pick", "side").code).not.toBe(0);
		p.precommitExits(1);
		p.reset();
		fs.writeFileSync(path.join(p.root, "f.txt"), "resolved\n");
		p.git("add", "--", "f.txt");

		expect(attempt(p.root, "cherry-pick", "--continue").code).not.toBe(0);
		expect(p.fired()).toEqual(["pre-commit"]);
	});
});
