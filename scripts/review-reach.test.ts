// @vitest-environment node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SHORT_SHA } from "./lib/git.js";
import {
	defineTemplate,
	initGitRepo,
	mkScratchDir,
	setIdentity,
} from "./lib/git-fixture.ts";
import { keptSpawn } from "./lib/kept-spawn.js";

const SCRIPT = path.join(__dirname, "review-reach.mts");

const fixture = defineTemplate((root) => {
	const hooks = path.join(root, "no-hooks");
	const originDir = path.join(root, "origin.git");
	initGitRepo(path.join(root, "seed"), hooks);
	git(root, "init", "-q", "--bare", originDir);
	git(path.join(root, "seed"), "push", "-q", originDir, "HEAD:refs/heads/main");
	const workDir = path.join(root, "work");
	git(root, "clone", "-q", "-b", "main", originDir, workDir);
	git(workDir, "config", "core.hooksPath", hooks);
	setIdentity(workDir);
});

let dir: string;
let origin: string;
let seed: string;
let work: string;
beforeEach(() => {
	dir = fs.realpathSync(mkScratchDir("review-reach-"));
	fixture.instantiate(dir);
	origin = path.join(dir, "origin.git");
	seed = path.join(dir, "seed");
	work = path.join(dir, "work");
	git(work, "remote", "set-url", "origin", origin);
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

function git(cwd: string, ...args: string[]): string {
	return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function commit(cwd: string, file: string, text: string): string {
	fs.mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
	fs.writeFileSync(path.join(cwd, file), text);
	git(cwd, "add", file);
	git(cwd, "commit", "-qm", `touch ${file}`);
	return git(cwd, "rev-parse", "HEAD");
}

function queue(name: string, file: string): string {
	git(seed, "fetch", "-q", origin, "main");
	git(seed, "checkout", "-q", "-B", name, "FETCH_HEAD");
	const sha = commit(seed, file, `${name}\n`);
	git(seed, "push", "-q", "-f", origin, `HEAD:refs/heads/queue/${name}`);
	return sha;
}

const reach = (cwd: string, args: string[]) =>
	keptSpawn("boundary").spawnSync(process.execPath, [SCRIPT, ...args], {
		cwd,
		encoding: "utf8",
		env: { ...process.env, CLAUDE_PROJECT_DIR: "" },
	});

describe("the sibling queue refs handed to the Reach axis (#8097)", () => {
	it("names each other queued ref that touches a path the diff touches, with the paths shared and the command that reads them", () => {
		const base = git(work, "rev-parse", "HEAD");
		const near = queue("near", "x.js");
		queue("far", "y.md");
		commit(work, "x.js", "mine\n");

		const r = reach(work, [base]);

		expect(r.status).toBe(0);
		expect(r.stdout).toContain(
			`queue/near at ${near.slice(0, SHORT_SHA)}: x.js`,
		);
		expect(r.stdout).toMatch(
			new RegExp(`git diff [0-9a-f]{40} ${near} -- x\\.js`),
		);
		expect(r.stdout).not.toContain("queue/far");
	});

	it("leaves out the session's own queue ref and a ref whose work is already on main", () => {
		queue("mine", "x.js");
		const landed = queue("landed", "x.js");
		git(seed, "push", "-q", origin, `${landed}:refs/heads/main`);
		git(work, "fetch", "-q", "origin");
		const tree = path.join(work, ".claude", "worktrees", "mine");
		git(work, "worktree", "add", "-q", "--detach", tree, "origin/main");
		commit(tree, "x.js", "mine again\n");

		const r = reach(tree, [git(tree, "rev-parse", "HEAD~1")]);

		expect(r.status).toBe(0);
		expect(r.stdout).not.toContain("queue/mine");
		expect(r.stdout).not.toContain("queue/landed");
		expect(r.stdout).toContain("No other queued ref touches a path");
	});

	it("reads the pinned tree's paths, not only HEAD's", () => {
		const base = git(work, "rev-parse", "HEAD");
		queue("near", "x.js");
		fs.writeFileSync(path.join(work, "x.js"), "staged\n");
		git(work, "add", "x.js");
		const tree = git(work, "write-tree");

		const r = reach(work, [base, tree]);

		expect(r.status).toBe(0);
		expect(r.stdout).toContain("queue/near");
	});

	it("reads the diff from where the start point and HEAD fork, as the review's three-dot diff does", () => {
		commit(work, "x.js", "mine\n");
		git(seed, "fetch", "-q", origin, "main");
		git(seed, "checkout", "-q", "-B", "main", "FETCH_HEAD");
		commit(seed, "z.js", "main moved\n");
		git(seed, "push", "-q", origin, "HEAD:refs/heads/main");
		queue("other", "z.js");

		const r = reach(work, ["origin/main"]);

		expect(r.status).toBe(0);
		expect(r.stdout).not.toContain("queue/other");
	});

	it("names a queued ref whose change will not read, rather than skipping it", () => {
		const base = git(work, "rev-parse", "HEAD");
		git(seed, "checkout", "-q", "--orphan", "stray");
		const sha = commit(seed, "x.js", "unrelated\n");
		git(seed, "push", "-q", origin, "HEAD:refs/heads/queue/stray");
		commit(work, "x.js", "mine\n");

		const r = reach(work, [base]);

		expect(r.status).toBe(0);
		expect(r.stdout).toContain(
			`queue/stray at ${sha.slice(0, SHORT_SHA)}: its change since origin/main will not read`,
		);
	});

	it("refuses a call with no start point, with the usage", () => {
		const r = reach(work, []);

		expect(r.status).toBe(2);
		expect(r.stderr).toContain("usage:");
	});

	it("refuses a start point git cannot read, with the usage", () => {
		const r = reach(work, ["no-such-ref"]);

		expect(r.status).toBe(2);
		expect(r.stderr).toContain(
			"The diff from no-such-ref to HEAD will not read",
		);
		expect(r.stderr).toContain("usage:");
	});

	it("says it reads the last fetched refs when the fetch fails, and still answers", () => {
		const base = git(work, "rev-parse", "HEAD");
		queue("near", "x.js");
		git(work, "fetch", "-q", "origin");
		commit(work, "x.js", "mine\n");
		git(work, "remote", "set-url", "origin", path.join(dir, "gone.git"));

		const r = reach(work, [base]);

		expect(r.status).toBe(0);
		expect(r.stderr).toContain("last fetched");
		expect(r.stdout).toContain("queue/near");
	});
});
