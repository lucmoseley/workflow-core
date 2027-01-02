// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { freshSandbox, store } from "./arbiter-testkit.ts";
import { initGitRepo } from "./git-fixture.ts";
import { runOnRealFds } from "./real-fd-run-testkit.ts";

const COMMIT_PATHS = path.resolve(__dirname, "..", "commit-paths.js");
const DOC = "docs/new.md";
const SESSION = "this-session";

let hooks = "";
const sb = freshSandbox((s) => {
	hooks = path.join(s.dir, "hooks");
	fs.mkdirSync(hooks);
	initGitRepo(s.repo, hooks);
	fs.writeFileSync(path.join(s.repo, "base.txt"), "base\n");
	git("add", "base.txt");
	git("commit", "-qm", "base");
	fs.mkdirSync(path.join(s.repo, "docs"), { recursive: true });
	fs.writeFileSync(path.join(s.repo, DOC), "a new document\n");
	const hook = path.join(hooks, "pre-commit");
	fs.writeFileSync(hook, '#!/bin/sh\necho "gate: refused" >&2\nexit 1\n');
	fs.chmodSync(hook, 0o755);
});

function git(...args: string[]) {
	return execFileSync("git", args, { cwd: sb.repo, encoding: "utf8" });
}

const commitPaths = (args = ["-m", "new doc", "--", DOC]) => {
	const r = runOnRealFds(COMMIT_PATHS, args, {
		cwd: sb.repo,
		configDir: sb.home,
		env: { ...process.env, CLAUDE_CODE_SESSION_ID: SESSION },
	});
	expect(r.stderr).toContain("gate: refused");
	expect(r.status).toBe(3);
	return r;
};

describe("a new file a commit-paths.js call names is recorded as this session's, though a gate refuses it (#7734)", () => {
	it("records one the call intent-adds itself", () => {
		commitPaths();
		expect(git("ls-files", "--", DOC)).toBe(`${DOC}\n`);
		expect(store.readWritesBy(SESSION)).toEqual([DOC]);
	});

	it.each([
		{ route: "a commit", args: ["-m", "new doc", "--", DOC] },
		{ route: "--check", args: ["--check", "--", DOC] },
	])("records one intent-added by hand, on $route", ({ args }) => {
		git("add", "-N", DOC);
		commitPaths(args);
		expect(store.readWritesBy(SESSION)).toEqual([DOC]);
	});

	it("records one a --patch call creates", () => {
		git("add", "-N", DOC);
		const patch = path.join(sb.dir, "new-doc.patch");
		fs.writeFileSync(patch, git("diff", "--", DOC));
		commitPaths(["-m", "new doc", "--patch", patch]);
		expect(store.readWritesBy(SESSION)).toEqual([DOC]);
	});

	it("goes on to the commit where the new file will not record, saying so", () => {
		fs.mkdirSync(store.paths.ledger(SESSION), { recursive: true });
		expect(commitPaths().stderr).toMatch(
			/new files among docs\/new\.md were not recorded as this session's/,
		);
	});
});
