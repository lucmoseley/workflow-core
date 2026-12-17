// @vitest-environment node
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import {
	commitCount,
	expectHeld,
	expectRefused,
	GATE,
	git,
	hold,
	holdRepoPerCase,
	hooks,
	leaveArtefacts,
	PLAIN,
	quietEnv,
	refusedIn,
	repo,
	SECRET,
	SID,
	scratch,
	WRITE_MARKER,
	write,
} from "./lib/review-hold-gate-testkit.ts";
import { runInProcess } from "./lib/run-in-process.js";
import { shellQuote } from "./lib/sh-quote.mts";

holdRepoPerCase();

describe("review-hold-gate.js — a replay's own bytes pass, anything added is held (#3905)", () => {
	const hookEnv = () => {
		const env: Record<string, string | undefined> = {
			...quietEnv(),
			CLAUDE_CODE_SESSION_ID: SID,
			GIT_EDITOR: "true",
		};
		delete env.GIT_REFLOG_ACTION;
		return env;
	};
	const hooked = (...args: string[]) =>
		spawnSync("git", ["-c", `core.hooksPath=${hooks}`, ...args], {
			cwd: repo,
			encoding: "utf8",
			env: hookEnv(),
		});

	const divergedPick = (paths: string[], conflicting: string[]) => {
		git("checkout", "-qb", "side");
		for (const p of paths) write(p, "theirs\n");
		git("add", "-A");
		git("commit", "-qm", "theirs");
		const pick = git("rev-parse", "HEAD");
		git("checkout", "-q", "main");
		for (const p of conflicting) write(p, "mine\n");
		if (conflicting.length > 0) {
			git("add", "-A");
			git("commit", "-qm", "mine");
		}
		return pick;
	};
	const stopOnConflict = (pick: string) =>
		expect(
			spawnSync("git", ["cherry-pick", pick], {
				cwd: repo,
				encoding: "utf8",
				env: quietEnv(),
			}).status,
		).toBe(1);
	const resolve = (rel: string, text: string) => {
		write(rel, text);
		git("add", "--", rel);
	};
	const held = (r: { status: number | null; stderr: string }, before: string) =>
		expectRefused(r, "there is no marker", before);
	const heldInProcess = (r: { status: number | null; stderr: string }) =>
		expectHeld(r, { fault: "there is no marker" });

	it("holds a conflict on a glob resolved with new bytes", () => {
		stopOnConflict(divergedPick([SECRET], [SECRET]));
		resolve(SECRET, "SNEAK\n");
		heldInProcess(hold([]));
	});

	it("holds a conflict on a glob resolved with new bytes, through git cherry-pick --continue", () => {
		stopOnConflict(divergedPick([SECRET], [SECRET]));
		resolve(SECRET, "SNEAK\n");
		const before = commitCount();
		held(hooked("cherry-pick", "--continue"), before);
		expect(fs.existsSync(path.join(repo, ".git", "CHERRY_PICK_HEAD"))).toBe(
			true,
		);
	});

	it("holds bytes added on a glob the picked commit never touched", () => {
		stopOnConflict(divergedPick([PLAIN], [PLAIN]));
		resolve(PLAIN, "resolved\n");
		resolve(SECRET, "SNEAK\n");
		heldInProcess(hold([]));
	});

	it("holds an extra edit to a glob the picked commit changed cleanly", () => {
		stopOnConflict(divergedPick([PLAIN, SECRET], [PLAIN]));
		resolve(PLAIN, "resolved\n");
		resolve(SECRET, "theirs\nSNEAK\n");
		heldInProcess(hold([]));
	});

	it("passes a conflict off the globs, its glob change as the picked commit made it", () => {
		stopOnConflict(divergedPick([PLAIN, SECRET], [PLAIN]));
		resolve(PLAIN, "resolved\n");
		const r = hold([]);
		expect(r.stderr).toBe("");
		expect(r.status).toBe(0);
	});

	it("passes a pick whose context drifted, its own change unaltered", () => {
		write(SECRET, "a\nb\nc\nd\ne\nf\ng\n");
		git("add", "-A");
		git("commit", "-qm", "seven lines");
		git("checkout", "-qb", "side");
		write(SECRET, "a\nb\nc\nd\ne\nf\nG\n");
		git("add", "-A");
		git("commit", "-qm", "theirs");
		const pick = git("rev-parse", "HEAD");
		git("checkout", "-q", "main");
		write(SECRET, "A\nb\nc\nd\ne\nf\ng\n");
		write(PLAIN, "mine\n");
		git("add", "-A");
		git("commit", "-qm", "mine");
		spawnSync("git", ["cherry-pick", "--no-commit", pick], {
			cwd: repo,
			env: quietEnv(),
		});
		fs.writeFileSync(path.join(repo, ".git", "CHERRY_PICK_HEAD"), `${pick}\n`);
		const r = hold([]);
		expect(r.stderr).toBe("");
		expect(r.status).toBe(0);
	});

	it("passes a clean pick of a glob change, with no marker", () => {
		const pick = divergedPick([SECRET], []);
		const r = hooked("cherry-pick", pick);
		expect(r.status).toBe(0);
		expect(git("show", "HEAD:lib/secret.js")).toBe("theirs");
	});

	describe("on the replay path, which reaches no pre-commit", () => {
		beforeEach(() => {
			fs.rmSync(path.join(hooks, "pre-commit"));
			fs.writeFileSync(
				path.join(hooks, "prepare-commit-msg"),
				`#!/bin/sh\nexec node ${shellQuote(GATE)}\n`,
				{ mode: 0o755 },
			);
		});

		it("passes a clean pick of a glob change, with no marker", () => {
			const r = hooked("cherry-pick", divergedPick([SECRET], []));
			expect(r.stderr).toBe("");
			expect(r.status).toBe(0);
			expect(git("show", `HEAD:${SECRET}`)).toBe("theirs");
		});

		it("holds --no-verify at a stopped pick on what it added", () => {
			stopOnConflict(divergedPick([SECRET], [SECRET]));
			resolve(SECRET, "SNEAK\n");
			const before = commitCount();
			const r = hooked("commit", "-qm", "land", "--no-verify");
			expect(r.status).toBe(1);
			expect(r.stderr).toContain("rule:review-hold");
			expect(commitCount()).toBe(before);
		});
	});

	it("clears a held pick on a marker for what it now carries", () => {
		stopOnConflict(divergedPick([SECRET], [SECRET]));
		resolve(SECRET, "reviewed\n");
		leaveArtefacts();
		const w = runInProcess(
			WRITE_MARKER,
			[
				"--base",
				"HEAD",
				"--findings",
				"0",
				"--tier",
				"escalated",
				"--areas",
				"secrets",
				"--paths",
				SECRET,
			],
			{ cwd: repo, env: { ...quietEnv(), CLAUDE_CODE_SESSION_ID: SID } },
		);
		expect(w.stderr).toBe("");
		const r = hold([]);
		expect(r.stderr).toBe("");
		expect(r.status).toBe(0);
	});

	it.each(["rebase-merge", "rebase-apply"])(
		"holds a commit made with a %s directory beside it",
		(dir) => {
			fs.mkdirSync(path.join(repo, ".git", dir));
			write(SECRET, "new\n");
			git("add", "--", SECRET);
			heldInProcess(hold([]));
		},
	);

	it("holds a pick resolved with new bytes on a glob in a linked worktree (#4383)", () => {
		const wt = path.join(scratch, "wt");
		const pick = divergedPick([SECRET], []);
		git("worktree", "add", "-q", "--detach", wt, "HEAD");
		write(SECRET, "mine\n", wt);
		git("-C", wt, "commit", "-qam", "mine");
		spawnSync("git", ["-C", wt, "cherry-pick", pick], { env: quietEnv() });
		write(SECRET, "resolved\n", wt);
		git("-C", wt, "add", "--", SECRET);
		const before = git("-C", wt, "rev-list", "--count", "HEAD");
		const r = spawnSync(
			"git",
			["-C", wt, "-c", `core.hooksPath=${hooks}`, "commit", "-qm", "land"],
			{ encoding: "utf8", env: hookEnv() },
		);
		refusedIn(r, wt, before);
	});
});
