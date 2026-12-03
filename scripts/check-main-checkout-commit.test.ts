// @vitest-environment node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { defineTemplate } from "./lib/git-fixture.ts";
import { runInProcess } from "./lib/run-in-process.js";

const SCRIPT = path.resolve(__dirname, "check-main-checkout-commit.js");

let tmp: string;
let main: string;
let worktree: string;

const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" }).trim();

const run = (cwd: string, env: Record<string, string> = {}) =>
	runInProcess(SCRIPT, [], {
		cwd,
		env: { ...process.env, WFC_MODULES: "", ...env },
	});

const mainAndWorktree = defineTemplate((at) => {
	const mainAt = path.join(at, "main");
	git(at, "init", "-q", "-b", "main", mainAt);
	git(mainAt, "config", "user.email", "t@t");
	git(mainAt, "config", "user.name", "t");
	git(mainAt, "commit", "-q", "--allow-empty", "-m", "seed");
	git(mainAt, "worktree", "add", "-q", "--detach", path.join(at, "wt"));
});

beforeEach(() => {
	tmp = mainAndWorktree.instantiate(
		fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "mcc-"))),
	);
	main = path.join(tmp, "main");
	worktree = path.join(tmp, "wt");
});

afterEach(() => {
	fs.rmSync(tmp, { recursive: true, force: true });
});

it("refuses a commit in a cut-over main checkout, naming the worktree route", () => {
	const r = run(main);
	expect(r.status).toBe(1);
	expect(r.stdout + r.stderr).toContain("which takes no commits");
	expect(r.stdout + r.stderr).toContain("session-checkout.js cut");
});

it("passes in a linked worktree", () => {
	expect(run(worktree).status).toBe(0);
});

it("passes a main checkout not yet cut over, its main tracking landing", () => {
	git(main, "config", "branch.main.merge", "refs/heads/landing");
	expect(run(main).status).toBe(0);
});

it("passes on the founder's escape", () => {
	expect(run(main, { WFC_ALLOW_BRANCH: "1" }).status).toBe(0);
});

it("passes the root commit, HEAD still unborn: the commit that starts a new repo's main (#2412)", () => {
	const fresh = path.join(tmp, "fresh");
	git(tmp, "init", "-q", "-b", "main", fresh);
	const r = run(fresh);
	expect(r.status, r.stdout + r.stderr).toBe(0);
	expect(r.stdout + r.stderr).toContain("this commit starts main");
});
