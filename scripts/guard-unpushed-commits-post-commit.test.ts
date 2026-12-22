// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { cutWorktree } from "./lib/git-fixture.ts";
import {
	commit,
	config,
	git,
	ledgerFile,
	root,
	run,
	sid,
} from "./lib/guard-unpushed-commits-testkit.ts";
import { ROWS } from "./lib/post-commit-rows.js";
import {
	buildHookEnv,
	linkedCommit,
	programs,
	quietPrograms,
	rowOf,
	runPostCommit,
	STEPS,
	stubProgram,
} from "./lib/post-commit-testkit.ts";
import {
	buildTempRepo,
	linkedWorktree,
	registerTempCleanup,
} from "./lib/precommit-gate-harness.js";
import { commitOverSequencer } from "./lib/precommit-gate-testkit.ts";
import { runInProcess } from "./lib/run-in-process.js";

const ARBITER = path.join(__dirname, "session-arbiter.js");

describe("session-arbiter.js record-commit", () => {
	const record = (sha: string, session = sid) =>
		runInProcess(ARBITER, ["record-commit", sha], {
			cwd: root,
			env: {
				...process.env,
				CLAUDE_CONFIG_DIR: config(),
				CLAUDE_PROJECT_DIR: root,
				CLAUDE_CODE_SESSION_ID: session,
			},
		});

	it("appends the sha to this session's ledger, silently, and the guard reads it", () => {
		const sha = commit("mine");
		const r = record(sha);
		expect([r.status, r.stdout, r.stderr]).toEqual([0, "", ""]);
		expect(fs.readFileSync(ledgerFile(), "utf8")).toBe(`${sha}\n`);
		expect(run()?.reason).toContain("mine");
	});

	it("records nothing without a session id, or for a non-sha", () => {
		for (const r of [record(commit("x"), ""), record("HEAD")])
			expect([r.status, r.stdout, r.stderr]).toEqual([0, "", ""]);
		expect(fs.existsSync(ledgerFile())).toBe(false);
	});

	it("prints its usage and exits 2 with no commit", () => {
		const r = record("");
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("usage: session-arbiter.js record-commit");
	});
});

describe(".husky/post-commit's unpushed count (#2408)", () => {
	function count(env: NodeJS.ProcessEnv = {}, cwd = root): string {
		const r = STEPS.unpushedReport(
			STEPS.buildRunIo({ cwd, env: { ...process.env, ...env } }),
		);
		expect(r.exit).toBe(0);
		expect(r.stderr).toBe("");
		return r.stdout;
	}

	it("is wired: the registry's first row runs it, on every route, a replay included", () => {
		expect(ROWS[0].id).toBe("unpushed-report");
		expect(ROWS[0].run).toBe(STEPS.unpushedReport);
		expect(ROWS[0].when).toBeUndefined();
	});

	it("counts the commits not on origin/main with the module off", () => {
		commit("mine");
		expect(count()).toBe(
			"\u001b[33m!\u001b[0m 1 commit not pushed to origin/main.\n",
		);
	});

	it("counts a session worktree's commits not on its queue ref with the module on", () => {
		const wt = cutWorktree(root, "q1");
		const wtGit = (...args: string[]) =>
			execFileSync("git", args, { cwd: wt, encoding: "utf8" }).trim();
		wtGit("push", "-q", "origin", "HEAD:refs/heads/queue/q1");
		wtGit("fetch", "-q", "origin");
		wtGit("commit", "-q", "--allow-empty", "-m", "mine");
		wtGit("commit", "-q", "--allow-empty", "-m", "mine too");
		expect(count({}, wt)).toContain("2 commits not pushed to origin/queue/q1.");
	});

	it("says the pushed ref is missing rather than counting against nothing", () => {
		git("update-ref", "-d", "refs/remotes/origin/main");
		commit("mine");
		expect(count()).toBe(
			"\u001b[33m!\u001b[0m origin/main does not exist here — nothing is tracking these commits.\n",
		);
	});

	it("says nothing with every commit pushed", () => {
		expect(count()).toBe("");
	});

	it("counts a linked worktree's commit under the redirects git hands its hook", () => {
		const { wt, env } = linkedCommit(root, path.dirname(root));
		execFileSync("git", ["update-ref", "refs/remotes/origin/main", "HEAD~1"], {
			cwd: wt,
		});
		expect(
			STEPS.unpushedReport(STEPS.buildRunIo({ cwd: wt, env })).stdout,
		).toContain("1 commit not pushed to origin/main.");
	});
});

describe(".husky/post-commit's record step", () => {
	const temps = registerTempCleanup(afterEach);

	const stubArbiter = () =>
		stubProgram("session-arbiter.js", ({ args, env }) => ({
			exit: 0,
			stdout: `${args.join(" ")} @ ${env.CLAUDE_PROJECT_DIR}\n`,
			stderr: "",
		}));

	function hookRepo() {
		const repo = buildTempRepo("post-commit-record-", temps);
		repo.git("commit", "-q", "--allow-empty", "-m", "one");
		return repo;
	}

	const headOf = (cwd: string) =>
		execFileSync("git", ["rev-parse", "HEAD"], {
			cwd,
			encoding: "utf8",
		}).trim();

	function runStep(cwd: string, env: NodeJS.ProcessEnv) {
		stubArbiter();
		const r = STEPS.recordCommitRow(
			STEPS.buildRunIo({ cwd, env: buildHookEnv(env) }),
			programs,
		);
		expect(r.exit).toBe(0);
		return { head: headOf(cwd), out: r.stdout };
	}

	async function runRegistry(cwd: string, env: NodeJS.ProcessEnv) {
		quietPrograms();
		stubArbiter();
		const r = await runPostCommit({ cwd, env: buildHookEnv(env) });
		expect(r.exit).toBe(0);
		return { head: headOf(cwd), out: r.stdout };
	}

	it("is wired: the registry's commit-record row runs it, standing down on the post-commit stand-down set", () => {
		const row = rowOf("commit-record");
		expect(row.run).toBe(STEPS.recordCommitRow);
		expect(row.when).toEqual({ unlessRoutes: ["post-commit-stand-down"] });
	});

	it("hands the arbiter the commit, rooted at the main worktree", () => {
		const repo = hookRepo();
		const { head, out } = runStep(repo.root, { CLAUDE_CODE_SESSION_ID: "s1" });
		expect(out.trim()).toBe(
			`record-commit ${head} @ ${fs.realpathSync(repo.root)}`,
		);
	});

	it("roots a linked worktree's commit at the main worktree too", () => {
		const repo = hookRepo();
		const linked = linkedWorktree(repo, temps);
		const { out } = runStep(linked, { CLAUDE_CODE_SESSION_ID: "s1" });
		expect(out.trim().endsWith(`@ ${fs.realpathSync(repo.root)}`)).toBe(true);
	});

	it("records nothing without a session id", () => {
		const repo = hookRepo();
		const { out } = runStep(repo.root, { CLAUDE_CODE_SESSION_ID: "" });
		expect(out).toBe("");
	});

	it("records a commit made over a leftover sequencer (#3298)", async () => {
		const repo = hookRepo();
		commitOverSequencer(repo.root, false);
		const { head, out } = await runRegistry(repo.root, {
			CLAUDE_CODE_SESSION_ID: "s1",
		});
		expect(out).toContain(`record-commit ${head}`);
	});

	it("records nothing mid revert sequence", async () => {
		const repo = hookRepo();
		commitOverSequencer(repo.root, true);
		const { out } = await runRegistry(repo.root, {
			CLAUDE_CODE_SESSION_ID: "s1",
		});
		expect(out).not.toContain("record-commit");
	});

	it("records nothing mid-replay", async () => {
		const repo = hookRepo();
		fs.writeFileSync(path.join(repo.root, ".git", "CHERRY_PICK_HEAD"), "x\n");
		const { out } = await runRegistry(repo.root, {
			CLAUDE_CODE_SESSION_ID: "s1",
		});
		expect(out).not.toContain("record-commit");
	});
});
