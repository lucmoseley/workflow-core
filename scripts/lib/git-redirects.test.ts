import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { execGit, gitSpawnOptions, spawnGitSync } from "./git.js";
import {
	defineTemplate,
	initGitRepo,
	mkDirOutsideRepo,
} from "./git-fixture.ts";

const raw = (cwd: string, args: string[], env = process.env) =>
	execFileSync("git", args, { cwd, env, encoding: "utf8" });

const hookRepos = defineTemplate((root) => {
	const hooks = path.join(root, "no-hooks");
	fs.mkdirSync(hooks);
	const own = path.join(root, "own");
	const other = path.join(root, "other");
	initGitRepo(own, hooks);
	initGitRepo(other, hooks);
	fs.mkdirSync(path.join(own, "sub"));
	fs.writeFileSync(path.join(other, "b.md"), "b\n");
	raw(other, ["add", "b.md"]);
	raw(other, ["commit", "-qm", "b"]);
	const inner = path.join(own, "inner.git");
	raw(root, ["init", "-q", "--bare", "-b", "main", inner]);
	raw(inner, ["fetch", "-q", other, "main:main"]);
	fs.rmSync(path.join(inner, "FETCH_HEAD"));
	const hookIndex = path.join(root, "hook-index");
	fs.copyFileSync(path.join(own, ".git", "index"), hookIndex);
	fs.writeFileSync(path.join(own, "staged-only.md"), "s\n");
	raw(own, ["add", "staged-only.md"], {
		...process.env,
		GIT_INDEX_FILE: hookIndex,
	});
});

describe("a hook's inherited index, under git.js's spawns (#5889, #5933)", () => {
	const startedIn = process.cwd();
	let base: string;
	let own: string;
	let other: string;
	let hookIndex: string;
	let before: Buffer;
	beforeEach(() => {
		base = hookRepos.instantiate(mkDirOutsideRepo("git-redirects-"));
		own = path.join(base, "own");
		other = path.join(base, "other");
		hookIndex = path.join(base, "hook-index");
		before = fs.readFileSync(hookIndex);
		vi.stubEnv("GIT_INDEX_FILE", hookIndex);
		process.chdir(own);
	});
	afterEach(() => {
		process.chdir(startedIn);
		fs.rmSync(base, { recursive: true, force: true });
	});

	it("is left alone by a worktree add from the hook's own tree", () => {
		execGit(["worktree", "add", "-q", "--detach", path.join(base, "wt")], {
			cwd: own,
			stdio: "ignore",
		});
		expect(fs.readFileSync(hookIndex)).toEqual(before);
	});

	it("is left alone by a write in another repository, named by cwd, -C or --git-dir", () => {
		execGit(["read-tree", "HEAD"], { cwd: other });
		execGit(["read-tree", "HEAD"], { cwd: path.join(own, "inner.git") });
		spawnGitSync(["--git-dir", path.join(other, ".git"), "read-tree", "HEAD"], {
			cwd: own,
		});
		spawnGitSync(["-C", other, "read-tree", "HEAD"], { cwd: own });
		spawnGitSync(
			[`--git-dir=${path.join(other, ".git")}`, "read-tree", "HEAD"],
			{ cwd: own },
		);
		expect(fs.readFileSync(hookIndex)).toEqual(before);
	});

	it("is what a read in the hook's own tree sees, from its top or below it", () => {
		const staged = (cwd?: string) =>
			execGit(["diff", "--cached", "--name-only"], {
				cwd,
				encoding: "utf8",
			}).split("\n");
		expect(staged(own)).toContain("staged-only.md");
		expect(staged()).toContain("staged-only.md");
		expect(staged(path.join(own, "sub"))).toContain("staged-only.md");
	});

	it("gives way to an index the caller sets itself", () => {
		const privateIndex = path.join(base, "private-index");
		execGit(["read-tree", "HEAD"], {
			cwd: other,
			env: { ...process.env, GIT_INDEX_FILE: privateIndex },
		});
		expect(
			raw(other, ["ls-files"], {
				...process.env,
				GIT_INDEX_FILE: privateIndex,
			}).split("\n"),
		).toContain("b.md");
		expect(fs.readFileSync(hookIndex)).toEqual(before);
	});

	it("leaves a spawn's options untouched where nothing is inherited", () => {
		vi.stubEnv("GIT_INDEX_FILE", undefined);
		vi.stubEnv("GIT_DIR", undefined);
		vi.stubEnv("GIT_WORK_TREE", undefined);
		const opts = { cwd: other, encoding: "utf8" as const };
		expect(gitSpawnOptions(opts, ["worktree", "list"])).not.toHaveProperty(
			"env",
		);
	});
});
