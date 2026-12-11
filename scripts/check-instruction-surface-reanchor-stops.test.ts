// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	commitGuard,
	dir,
	expectReanchors,
	expectRefused,
	expectUncommittedRefused,
	git,
	gitRepoFixture,
	resolveGuard,
	reword,
	run,
	startFrom,
	surfaceDirFixture,
} from "./lib/check-instruction-surface-testkit.ts";

surfaceDirFixture();

describe("reading git rather than the working tree", () => {
	const { baselinedRepo, divergeOnGuard } = gitRepoFixture();

	it("refuses to re-anchor mid-merge, writing nothing, and re-anchors once the merge commits (#6079)", () => {
		const base = divergeOnGuard();
		git("checkout", "-q", base);
		expect(() => git("merge", "-q", "side")).toThrow();
		resolveGuard();
		expectRefused("a merge is in progress (MERGE_HEAD)", "git commit");

		git("commit", "-q", "--no-edit");
		expectReanchors();
	});

	it.each([
		["CHERRY_PICK_HEAD", "cherry-pick", "git cherry-pick --continue"],
		["REVERT_HEAD", "revert", "git revert --continue"],
	])(
		"refuses to re-anchor while %s stands, naming how to finish (#6079)",
		(marker, what, finish) => {
			startFrom(baselinedRepo);
			const head = git("rev-parse", "HEAD").trim();
			fs.writeFileSync(
				git("rev-parse", "--path-format=absolute", "--git-path", marker).trim(),
				`${head}\n`,
			);
			const r = run("--rebaseline", "--no-claim");
			expect(r.status).toBe(2);
			expect(r.out).toContain(`a ${what} is in progress (${marker})`);
			expect(r.out).toContain(`(${finish})`);
		},
	);

	describe("a rebase or am stopped on a pick (#6099)", () => {
		const StagedPick =
			"a rebase is in progress (REBASE_HEAD, with the index differing from HEAD)";
		const rebaseWith = (todoEdit: string, onto: string) =>
			git(
				"-c",
				`sequence.editor=sed -i '${todoEdit}'`,
				"rebase",
				"-q",
				"-i",
				onto,
			);

		it.each([
			["the merge backend", []],
			["the apply backend", ["--apply"]],
		])(
			"refuses during a conflicted rebase on %s, unresolved and resolved, and re-anchors once it continues",
			(_backend, flags) => {
				const base = divergeOnGuard();
				expect(() => git("rebase", "-q", ...flags, base)).toThrow();
				expectRefused(StagedPick, "git rebase --continue");
				resolveGuard();
				expectRefused(StagedPick, "git rebase --continue");

				git("-c", "core.editor=true", "rebase", "--continue");
				expectReanchors();
			},
		);

		it.each([
			["a plain git am, its index still at HEAD", []],
			["a three-way git am", ["-3"]],
		])(
			"refuses during %s, and re-anchors once it continues",
			(_route, flags) => {
				const base = divergeOnGuard();
				const patch = git("format-patch", "-1", "--stdout", "side");
				git("checkout", "-q", base);
				fs.writeFileSync(path.join(dir, "side.patch"), patch);
				expect(() => git("am", "-q", ...flags, "side.patch")).toThrow();
				expectRefused(
					"an am is in progress (rebase-apply)",
					"git am --continue",
				);

				resolveGuard();
				git("am", "--continue");
				expectReanchors();
			},
		);

		it("refuses during a conflicted fixup, naming git rebase --continue", () => {
			startFrom(baselinedRepo);
			for (const wording of ["first", "second", "third"]) {
				reword(wording);
				commitGuard(wording);
			}
			expect(() => rebaseWith("2d;3s/^pick/fixup/", "HEAD~3")).toThrow();
			expectRefused(StagedPick, "git rebase --continue");
		});

		it("re-anchors at a clean edit stop, and names git commit --amend once it stages a change", () => {
			startFrom(baselinedRepo);
			reword("edited wording");
			commitGuard("edit me");
			rebaseWith("1s/^pick/edit/", "HEAD~1");
			expect(git("rev-parse", "-q", "--verify", "REBASE_HEAD").trim()).not.toBe(
				"",
			);
			expectReanchors();

			reword("amended wording");
			git("add", "scripts/guard-two.sh");
			expectRefused(StagedPick, "git commit --amend");
		});

		it("leaves a break stop's staged change to the uncommitted-input refusal (#7348)", () => {
			startFrom(baselinedRepo);
			reword("before the break");
			commitGuard("before the break");
			rebaseWith("1a break", "HEAD~1");
			reword("staged at the break");
			git("add", "scripts/guard-two.sh");
			expectUncommittedRefused([], "scripts/guard-two.sh");
			expect(run("--rebaseline", "--no-claim", "--at", "HEAD").status).toBe(0);
		});
	});
});
