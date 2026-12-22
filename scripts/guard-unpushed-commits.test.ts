// @vitest-environment node

import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { coreFile } from "./lib/core-path-testkit.ts";
import { cutWorktree } from "./lib/git-fixture.ts";
import {
	commit,
	config,
	GUARD,
	git,
	ledger,
	root,
	run,
	sid,
} from "./lib/guard-unpushed-commits-testkit.ts";
import { readStopGuardBlock } from "./lib/stop-guard-testkit.ts";

describe("the session's own worktree, then the main checkout (#4243, #4272)", () => {
	const runIn = (wt: string) =>
		readStopGuardBlock(GUARD, {
			dir: root,
			worktree: wt,
			sid,
			config: config(),
			message: "result: done.",
		});

	it("names a commit on the worktree's HEAD, read against the host's ledger", () => {
		const wt = cutWorktree(root);
		execFileSync("git", ["commit", "-q", "--allow-empty", "-m", "in wt"], {
			cwd: wt,
		});
		ledger([
			execFileSync("git", ["rev-parse", "HEAD"], {
				cwd: wt,
				encoding: "utf8",
			}).trim(),
		]);
		const out = runIn(wt);
		expect(out?.reason).toContain(
			"1 commit(s) this session made are not on origin/main",
		);
		expect(out?.reason).toContain("in wt");
	});

	it("names the main checkout's unpushed commit when the worktree's HEAD carries none", () => {
		const wt = cutWorktree(root);
		ledger([commit("in main")]);
		const out = runIn(wt);
		expect(out?.reason).toContain(
			`1 commit(s) this session made in the main checkout (${root}) are not on origin/main`,
		);
		expect(out?.reason).toContain("in main");
	});

	it("names both checkouts' commits in one warning", () => {
		const wt = cutWorktree(root);
		const inMain = commit("in main");
		execFileSync("git", ["commit", "-q", "--allow-empty", "-m", "in wt"], {
			cwd: wt,
		});
		ledger([
			inMain,
			execFileSync("git", ["rev-parse", "HEAD"], {
				cwd: wt,
				encoding: "utf8",
			}).trim(),
		]);
		const reason = runIn(wt)?.reason ?? "";
		expect(reason).toContain(
			"1 commit(s) this session made are not on origin/main",
		);
		expect(reason).toContain("in the main checkout");
		expect(reason.indexOf("in wt")).toBeLessThan(reason.indexOf("in main"));
		expect(reason.split("The push is your own act").length).toBe(2);
	});

	it("names a commit both HEADs reach once, under the worktree", () => {
		ledger([commit("on both")]);
		const reason = runIn(cutWorktree(root))?.reason ?? "";
		expect(reason).toContain(
			"1 commit(s) this session made are not on origin/main",
		);
		expect(reason).not.toContain("in the main checkout");
	});

	it("passes on a main checkout fast-forwarded onto the session's pushed branch", () => {
		const wt = cutWorktree(root);
		const inWt = (...args: string[]) =>
			execFileSync("git", args, { cwd: wt, encoding: "utf8" }).trim();
		inWt("switch", "-q", "-c", "spike/x");
		inWt("commit", "-q", "--allow-empty", "-m", "pushed from wt");
		inWt("push", "-q", "-u", "origin", "spike/x");
		git("merge", "-q", "--ff-only", "spike/x");
		ledger([inWt("rev-parse", "HEAD")]);
		expect(runIn(wt)).toBeNull();
	});
});

describe("the warning", () => {
	it("names this session's commits that are not on origin/main", () => {
		const a = commit("first of mine");
		const b = commit("second of mine");
		ledger([a, b]);
		const out = run();
		expect(out?.decision).toBe("block");
		expect(out?.reason).toContain("A warning, not a refusal");
		expect(out?.reason).toContain("2 commit(s)");
		expect(out?.reason).toContain("origin/main");
		expect(out?.reason).toContain(`${b.slice(0, 7)}`);
		expect(out?.reason).toContain("first of mine");
		expect(out?.reason).toContain("second of mine");
	});

	it("says nothing when the session made no commit", () => {
		commit("their commit");
		expect(run()).toBeNull();
	});

	it("says nothing once the session's commits are pushed", () => {
		ledger([commit("mine")]);
		git("push", "-q", "origin", "main");
		expect(run()).toBeNull();
	});

	it("never names a neighbour's unpushed commit", () => {
		const mine = commit("mine");
		commit("their commit");
		ledger([mine]);
		const out = run();
		expect(out?.reason).toContain("1 commit(s)");
		expect(out?.reason).toContain("mine");
		expect(out?.reason).not.toContain("their commit");
	});

	it("says nothing where only a neighbour's commits are unpushed", () => {
		const mine = commit("mine");
		git("push", "-q", "origin", "main");
		commit("their commit");
		ledger([mine]);
		expect(run()).toBeNull();
	});

	it("says nothing about a commit no longer on HEAD", () => {
		const mine = commit("rewound");
		git("reset", "-q", "--hard", "HEAD~1");
		ledger([mine]);
		expect(run()).toBeNull();
	});

	it("says nothing where the pushed ref does not resolve", () => {
		git("update-ref", "-d", "refs/remotes/origin/main");
		ledger([commit("mine")]);
		expect(run()).toBeNull();
	});

	it("reads the main worktree's ledger from a session started in a linked one", () => {
		ledger([commit("mine")]);
		const linked = `${root}-wt`;
		git("worktree", "add", "-q", "--detach", linked);
		expect(run(undefined, undefined, linked)?.reason).toContain("mine");
	});

	it("says nothing where the ledger names a sha git does not have", () => {
		ledger(["0".repeat(40)]);
		expect(run()).toBeNull();
	});
});

describe("a session worktree's commits (#2408, #4485)", () => {
	const sessionCommit = (subject: string) => {
		const wt = cutWorktree(root, "q1");
		const wtGit = (...args: string[]) =>
			execFileSync("git", args, { cwd: wt, encoding: "utf8" }).trim();
		wtGit("commit", "-q", "--allow-empty", "-m", subject);
		const sha = wtGit("rev-parse", "HEAD");
		ledger([sha]);
		return { wt, wtGit, sha };
	};

	it("names a session worktree's commit on origin/main's tip but not on its queue ref, once it has one", () => {
		const { wt, wtGit } = sessionCommit("mine");
		wtGit("push", "-q", "origin", "HEAD~1:refs/heads/queue/q1");
		wtGit("fetch", "-q", "origin");
		const out = run(undefined, undefined, wt);
		expect(out?.reason).toContain("not on origin/queue/q1");
		expect(out?.reason).toContain("mine");
	});

	it("tells the session to land, which pushes its queue ref", () => {
		const { wt } = sessionCommit("mine");
		const out = run(undefined, undefined, wt);
		expect(out?.reason).toContain(
			`land it with \`node ${coreFile("scripts/session-checkout.js")} land\`, which pushes your queue ref.`,
		);
		expect(out?.reason).toContain(
			"The push is your own act (`rule:push-cadence`)",
		);
		expect(out?.reason).not.toMatch(/push to `origin\/main`/);
		expect(out?.reason).not.toMatch(
			/npm run (test|typecheck)|tests? (you touched )?pass/,
		);
	});

	it("says nothing once the commit is on the session's queue ref", () => {
		const { wt, wtGit } = sessionCommit("mine");
		wtGit("push", "-q", "origin", "HEAD:refs/heads/queue/q1");
		wtGit("fetch", "-q", "origin");
		expect(run(undefined, undefined, wt)).toBeNull();
	});
});
