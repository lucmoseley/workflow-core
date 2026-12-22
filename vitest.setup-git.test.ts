// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { initGitRepo } from "./scripts/lib/git-fixture.ts";
import { readGitLocalEnvVars } from "./scripts/lib/git-local-env.js";
import { runNestedVitest } from "./scripts/lib/vitest-setup-testkit.ts";

const GIT_LOCALS = readGitLocalEnvVars();

describe("a run started under a worktree's exported git variables (#1677)", () => {
	let dir: string;
	let gitDir: string;

	beforeEach(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), "wfc-git-env-"));
		const git = (...args: string[]) =>
			execFileSync("git", args, { cwd: dir, stdio: "pipe" });
		const hooks = path.join(dir, "no-hooks");
		fs.mkdirSync(hooks);
		initGitRepo(path.join(dir, "scratch"), hooks);
		git("-C", "scratch", "worktree", "add", "-q", "--detach", "../wt");
		gitDir = path.join(dir, "scratch", ".git", "worktrees", "wt");
		fs.writeFileSync(
			path.join(dir, "probe.test.ts"),
			`import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
test("probe", () => {
	const out = process.env.PROBE_OUT as string;
	const fresh = path.join(out, "fresh");
	execFileSync("git", ["init", "-q", fresh]);
	execFileSync("git", ["config", "user.email", "t@t"], { cwd: fresh });
	const seen = Object.fromEntries(
		Object.entries(process.env).filter(([k]) => k.startsWith("GIT_")),
	);
	fs.writeFileSync(path.join(out, "env.json"), JSON.stringify(seen));
});
`,
		);
	});
	afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

	const runProbe = (leaked: Record<string, string>, withSetup = true) =>
		runNestedVitest(dir, { ...process.env, ...leaked }, "env.json", {
			withSetup,
		}) as Record<string, string>;
	const readCoreBare = () =>
		execFileSync(
			"git",
			["-C", path.join(dir, "scratch"), "config", "core.bare"],
			{ encoding: "utf8" },
		).trim();

	it("marks the worktree's main repo bare without the setup file: the control", () => {
		runProbe({ GIT_DIR: gitDir }, false);
		expect(readCoreBare()).toBe("true");
	});

	it("leaves the worktree's main repo non-bare when a fixture runs a plain git init", () => {
		runProbe({ GIT_DIR: gitDir });
		expect(readCoreBare()).toBe("false");
	});

	it("writes a fixture's identity into the file GIT_CONFIG names without the setup file: the control", () => {
		const sentinel = path.join(dir, "sentinel.gitconfig");
		fs.writeFileSync(sentinel, "");
		runProbe({ GIT_CONFIG: sentinel }, false);
		expect(fs.readFileSync(sentinel, "utf8")).toContain("t@t");
	});

	it("leaves the file GIT_CONFIG names unchanged when a fixture sets its identity (#6011)", () => {
		const sentinel = path.join(dir, "sentinel.gitconfig");
		fs.writeFileSync(sentinel, "");
		runProbe({ GIT_CONFIG: sentinel });
		expect(fs.readFileSync(sentinel, "utf8")).toBe("");
	});

	it("hands the worker none of the variables git rev-parse --local-env-vars names, but the suite's own config count", () => {
		const scratch = path.join(dir, "scratch", ".git");
		const leaked: Record<string, string> = {
			GIT_DIR: gitDir,
			GIT_WORK_TREE: path.join(dir, "wt"),
			GIT_INDEX_FILE: path.join(gitDir, "index"),
			GIT_COMMON_DIR: scratch,
			GIT_OBJECT_DIRECTORY: path.join(scratch, "objects"),
			GIT_ALTERNATE_OBJECT_DIRECTORIES: path.join(scratch, "objects"),
			GIT_PREFIX: "sub/",
			GIT_CONFIG: path.join(dir, "leaked.gitconfig"),
			GIT_CONFIG_PARAMETERS: "'probe.leak'='1'",
			GIT_CONFIG_COUNT: "1",
			GIT_CONFIG_KEY_0: "probe.leak",
			GIT_CONFIG_VALUE_0: "1",
			GIT_IMPLICIT_WORK_TREE: "0",
			GIT_GRAFT_FILE: path.join(dir, "leaked-grafts"),
			GIT_NO_REPLACE_OBJECTS: "1",
			GIT_REPLACE_REF_BASE: "refs/leaked/",
			GIT_SHALLOW_FILE: path.join(dir, "leaked-shallow"),
		};
		for (const name of GIT_LOCALS) leaked[name] ??= "leaked";
		const seen = runProbe(leaked);
		expect(
			GIT_LOCALS.filter((name) => name !== "GIT_CONFIG_COUNT" && name in seen),
		).toEqual([]);
		expect(seen.GIT_CONFIG_COUNT).toBe("2");
	});
});
