import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initGitRepo, mkDirOutsideRepo } from "./git-fixture";

const lib = createRequire(__filename)("./git.js") as typeof import("./git.js");

const raw = (cwd: string, args: string[], env = process.env) =>
	execFileSync("git", args, { cwd, env, encoding: "utf8" });

describe("a hook's inherited index, under git.js's spawns (#5889, #5933)", () => {
	let base: string;
	let own: string;
	let other: string;
	let hookIndex: string;
	let before: Buffer;
	beforeEach(() => {
		base = fs.realpathSync(mkDirOutsideRepo("git-redirects-"));
		const hooks = path.join(base, "no-hooks");
		fs.mkdirSync(hooks);
		own = path.join(base, "own");
		other = path.join(base, "other");
		initGitRepo(own, hooks);
		initGitRepo(other, hooks);
		fs.writeFileSync(path.join(other, "b.md"), "b\n");
		raw(other, ["add", "b.md"]);
		raw(other, ["commit", "-qm", "b"]);
		hookIndex = path.join(base, "hook-index");
		fs.copyFileSync(path.join(own, ".git", "index"), hookIndex);
		fs.writeFileSync(path.join(own, "staged-only.md"), "s\n");
		raw(own, ["add", "staged-only.md"], {
			...process.env,
			GIT_INDEX_FILE: hookIndex,
		});
		before = fs.readFileSync(hookIndex);
		vi.stubEnv("GIT_INDEX_FILE", hookIndex);
		vi.spyOn(process, "cwd").mockReturnValue(own);
	});
	afterEach(() => {
		vi.unstubAllEnvs();
		vi.restoreAllMocks();
		fs.rmSync(base, { recursive: true, force: true });
	});

	it("is left alone by a worktree add from the hook's own tree", () => {
		lib.execGit(["worktree", "add", "-q", "--detach", path.join(base, "wt")], {
			cwd: own,
			stdio: "ignore",
		});
		expect(fs.readFileSync(hookIndex)).toEqual(before);
	});

	it("is left alone by a write in another repository, named by cwd or -C", () => {
		lib.execGit(["read-tree", "HEAD"], { cwd: other });
		lib.spawnGitSync(["-C", other, "read-tree", "HEAD"], { cwd: own });
		expect(fs.readFileSync(hookIndex)).toEqual(before);
	});

	it("is what a read in the hook's own tree sees", () => {
		const listed = lib.execGit(["ls-files"], { cwd: own, encoding: "utf8" });
		expect(listed.split("\n")).toContain("staged-only.md");
		expect(
			lib.execGit(["ls-files"], { encoding: "utf8" }).split("\n"),
		).toContain("staged-only.md");
	});

	it("gives way to an index the caller sets itself", () => {
		const privateIndex = path.join(base, "private-index");
		lib.execGit(["read-tree", "HEAD"], {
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
		vi.unstubAllEnvs();
		const opts = { cwd: other, encoding: "utf8" as const };
		expect(lib.gitSpawnOptions(opts, ["worktree", "list"])).not.toHaveProperty(
			"env",
		);
	});
});
