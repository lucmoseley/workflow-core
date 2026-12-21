// @vitest-environment node
// #8184

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { cutWorktree, defineTemplate } from "./lib/git-fixture.ts";
import {
	arbiter,
	buildIssue,
	claim,
	dir,
	run,
	seedHost,
	serve,
	sid,
} from "./lib/guard-inventory-testkit.ts";
import {
	HAND_OFF,
	NEEDS_INPUT,
	POSTED,
	ROUND,
} from "./lib/round-ending-fixture.ts";
import type { StopRun } from "./lib/stop-guard-testkit.ts";

function wrote(rel: string, session = sid, tree = dir) {
	arbiter(["record", rel], session, tree);
}

describe("the hand-off on a posted round (#2391)", () => {
	const withHandOff = (handOff: string, opts: Partial<StopRun> = {}) => {
		serve({
			r0: {
				n31: buildIssue("OPEN", [
					{ ...POSTED, body: `${ROUND}\n\n${handOff}` },
				]),
			},
		});
		claim(31, opts.sid ?? sid);
		return run(NEEDS_INPUT, opts);
	};
	const diffBlock =
		"<details><summary>diff</summary>\n\n```diff\ndiff --git a/src/a.txt b/src/a.txt\n--- a/src/a.txt\n+++ b/src/a.txt\n@@ -1 +1 @@\n-one\n+two\n```\n\n</details>";

	it("refuses a round comment with no block, teaching its shape", () => {
		const reason = withHandOff("");
		expect(reason).toContain("carries no `**Hand-off:**` block");
		expect(reason).toContain(
			"- Blocked on: <the round's Q numbers, or what the park waits on>",
		);
	});

	it("refuses a malformed block, naming each fault", () => {
		const reason = withHandOff(
			"**Hand-off:**\n- Base: HEAD\n- Done: none\n- Blocked on: Q2\n- Uncommitted: none",
		);
		expect(reason).toContain("`Left:` line is missing or empty");
		expect(reason).toContain("`Base:` is `HEAD`, not a commit sha");
		expect(reason).toContain("does not name the round's Q1");
	});

	it("refuses uncommitted files with no diff for them", () => {
		expect(
			withHandOff(
				HAND_OFF.replace("Uncommitted: none", "Uncommitted: src/a.txt"),
			),
		).toContain("names files but no fenced `diff` block follows");
		expect(
			withHandOff(
				`${HAND_OFF.replace("Uncommitted: none", "Uncommitted: src/a.txt, src/b.txt")}\n${diffBlock}`,
				{ sid: `${sid}-b` },
			),
		).toContain("carries no `diff --git a/src/b.txt` section");
	});

	describe("against the session's write ledger", () => {
		const commitIn = (cwd: string, ...args: string[]) =>
			execFileSync(
				"git",
				["-c", "user.email=t@t", "-c", "user.name=t", ...args],
				{
					cwd,
					stdio: "pipe",
				},
			);
		const commit = (...args: string[]) => commitIn(dir, ...args);
		const ledgerRepo = defineTemplate((root) => {
			fs.mkdirSync(path.join(root, "src"));
			fs.writeFileSync(path.join(root, "src", "a.txt"), "one\n");
			commitIn(root, "init", "-q");
			commitIn(root, "add", "src/a.txt");
			commitIn(root, "commit", "-qm", "base");
		});
		beforeEach(() => {
			ledgerRepo.instantiate(dir);
			seedHost();
			fs.writeFileSync(path.join(dir, "src", "a.txt"), "two\n");
		});

		it("refuses a dirty ledgered file the block does not name", () => {
			wrote("src/a.txt");
			const reason = withHandOff(HAND_OFF);
			expect(reason).toContain(
				"`src/a.txt` is uncommitted and unnamed in the hand-off",
			);
			expect(reason).toContain("then `git restore` `src/a.txt` to HEAD");
		});

		it("refuses a new untracked ledgered file, naming `git add -N`", () => {
			fs.writeFileSync(path.join(dir, "src", "new.txt"), "fresh\n");
			wrote("src/new.txt");
			const reason = withHandOff(HAND_OFF);
			expect(reason).toContain("`src/new.txt` is uncommitted");
			expect(reason).toContain("`git add -N` a new file first");
		});

		it("owes a file the block names its restore, and passes once it is clean", () => {
			wrote("src/a.txt");
			const named = `${HAND_OFF.replace("Uncommitted: none", "Uncommitted: `src/a.txt`")}\n${diffBlock}`;
			const reason = withHandOff(named);
			expect(reason).not.toContain("unnamed");
			expect(reason).toContain("`git restore` `src/a.txt` to HEAD");
			commit("checkout", "-q", "src/a.txt");
			expect(withHandOff(named)).toBe("");
		});

		it("leaves a dirty file only a neighbour wrote alone", () => {
			wrote("src/a.txt", `${sid}-other`);
			expect(withHandOff(HAND_OFF)).toBe("");
		});

		it("reads the dirt of the session's own worktree, naming it as the worktree does (#4243)", () => {
			commit("checkout", "-q", "src/a.txt");
			const wt = cutWorktree(dir);
			fs.writeFileSync(path.join(wt, "src", "a.txt"), "three\n");
			wrote("src/a.txt", sid, wt);
			const reason = withHandOff(HAND_OFF, { worktree: wt });
			expect(reason).toContain(
				"`src/a.txt` is uncommitted and unnamed in the hand-off",
			);
		});

		it("leaves the main checkout's dirt alone for a session in its worktree (#4243)", () => {
			wrote("src/a.txt");
			const wt = cutWorktree(dir);
			expect(withHandOff(HAND_OFF, { worktree: wt })).toBe("");
		});
	});

	it("judges the newest comment holding the round, not an older one", () => {
		serve({
			r0: {
				n31: buildIssue("OPEN", [
					POSTED,
					{
						...POSTED,
						body: `${ROUND}\n\n${HAND_OFF.replace("abc1234", "HEAD")}`,
					},
				]),
			},
		});
		claim(31);
		expect(run(NEEDS_INPUT)).toContain("`Base:` is `HEAD`");
	});

	it("reads a markdown diff's fence-shaped context line as diff, not its close", () => {
		const md =
			"<details>\n\n```diff\ndiff --git a/d.md b/d.md\n--- a/d.md\n+++ b/d.md\n@@ -1,3 +1,3 @@\n ```\n-x\n+y\n```\n\n</details>";
		const named = (files: string) =>
			`${HAND_OFF.replace("Uncommitted: none", `Uncommitted: ${files}`)}\n${md.replace("```\n\n</details>", "diff --git a/e.md b/e.md\n```\n\n</details>")}`;
		expect(withHandOff(named("d.md, e.md"))).toBe("");
	});

	it("passes a well-formed block, bold field names included", () => {
		expect(
			withHandOff(
				HAND_OFF.replace("- Base:", "- **Base:**").replace(
					"- Left:",
					"**Left:**",
				),
			),
		).toBe("");
	});
});
