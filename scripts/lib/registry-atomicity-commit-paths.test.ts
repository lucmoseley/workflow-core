// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	add,
	atomicityPerCase,
	commit,
	dir,
	faults,
	git,
	readFaultReasons,
	repo,
	run,
	type Verdict,
} from "./registry-atomicity-testkit.ts";

atomicityPerCase();

describe("a commit-paths.js commit (#1727)", () => {
	const viaScript = (paths: string) =>
		`node scripts/commit-paths.js -m "x" -- ${paths}`;

	const untracked = (rel: string, body: string) =>
		fs.writeFileSync(path.join(repo, rel), body);

	const refusesCheckNew = (v: Verdict) => {
		expect(v.denied).toBe(true);
		expect(v.reason).toContain("scripts/check-new.js");
		expect(v.reason).toContain("CALLED_ELSEWHERE");
	};

	it("refuses an untracked new checker with no caller and no test, in the hand form's words", () => {
		untracked("scripts/check-new.js", "// new\n");
		const v = run(viaScript("scripts/check-new.js"));
		git(repo, "add", "-N", "--", "scripts/check-new.js");
		const hand = run(commit("scripts/check-new.js"));
		refusesCheckNew(v);
		expect(v.reason).toContain("no caller");
		expect(v.reason).toBe(hand.reason);
	});

	it("allows the same commit carrying its caller and its sibling test, none of them yet known to git", () => {
		untracked("scripts/check-new.js", "// new\n");
		untracked("scripts/check-new.test.ts", "// covered\n");
		untracked(
			"scripts/wire.sh",
			"#!/usr/bin/env bash\nnode scripts/check-new.js\n",
		);
		expect(
			run(
				viaScript(
					"scripts/check-new.js scripts/check-new.test.ts scripts/wire.sh",
				),
			).denied,
		).toBe(false);
	});

	it("reads the script by an absolute path, behind -F and node's own flags, a valued one included", () => {
		add("scripts/check-new.js", "// new\n");
		refusesCheckNew(
			run(
				`node --no-warnings -r ./x.js ${path.join(repo, "scripts/commit-paths.js")} -F msg.txt -- scripts/check-new.js`,
			),
		);
	});

	it("reads the script behind a quoted variable directory", () => {
		add("scripts/check-new.js", "// new\n");
		refusesCheckNew(
			run(
				'node "$CLAUDE_PROJECT_DIR"/scripts/commit-paths.js -m x -- scripts/check-new.js',
			),
		);
	});

	it("reads a call a heredoc-fed shell runs (#6689)", () => {
		add("scripts/check-new.js", "// new\n");
		refusesCheckNew(
			run(
				"bash <<OUT\nnode scripts/commit-paths.js -m x -- scripts/check-new.js\nOUT",
			),
		);
	});

	it("judges paths from the directory the call runs in", () => {
		add("scripts/check-new.js", "// new\n");
		refusesCheckNew(
			run("cd scripts && node ../scripts/commit-paths.js -m x -- check-new.js"),
		);
	});

	const patchCreating = (rels: string[]) => {
		git(repo, "add", "-N", "--", ...rels);
		fs.writeFileSync(
			path.join(repo, "p.diff"),
			git(repo, "diff", "HEAD", "-U0", "--", ...rels),
		);
		git(repo, "reset", "-q", "--", ...rels);
	};

	it("refuses a new checker its --patch creates, with no caller and no test", () => {
		untracked("scripts/check-new.js", "// new\n");
		patchCreating(["scripts/check-new.js"]);
		refusesCheckNew(run("node scripts/commit-paths.js -m x --patch p.diff"));
	});

	it("allows a --patch creating the checker, its caller and its test together", () => {
		untracked("scripts/check-new.js", "// new\n");
		untracked("scripts/check-new.test.ts", "// covered\n");
		untracked(
			"scripts/wire.sh",
			"#!/usr/bin/env bash\nnode scripts/check-new.js\n",
		);
		patchCreating([
			"scripts/check-new.js",
			"scripts/check-new.test.ts",
			"scripts/wire.sh",
		]);
		expect(
			run("cd scripts && node commit-paths.js -m x --patch ../p.diff").denied,
		).toBe(false);
	});

	const twoHunkWire = () => {
		fs.writeFileSync(
			path.join(repo, "scripts", "wire.sh"),
			"#!/usr/bin/env bash\necho a\necho kept\n",
		);
		git(repo, "add", "--", "scripts/wire.sh");
		git(repo, "-c", "core.hooksPath=/dev/null", "commit", "-qm", "wire");
		fs.writeFileSync(
			path.join(repo, "scripts", "wire.sh"),
			"#!/usr/bin/env bash\necho b\necho kept\nnode scripts/check-new.js\n",
		);
	};

	const dropCallerHunk = () => {
		const at = path.join(repo, "p.diff");
		fs.writeFileSync(
			at,
			fs
				.readFileSync(at, "utf8")
				.replace(/@@[^\n]*@@[^\n]*\n\+node scripts\/check-new\.js\n/, ""),
		);
	};

	it("judges a --patch file on HEAD plus its patch, not on a neighbour's hunk beside it (#2894)", () => {
		untracked("scripts/check-new.js", "// new\n");
		untracked("scripts/check-new.test.ts", "// covered\n");
		twoHunkWire();
		patchCreating([
			"scripts/check-new.js",
			"scripts/check-new.test.ts",
			"scripts/wire.sh",
		]);
		dropCallerHunk();
		refusesCheckNew(run("node scripts/commit-paths.js -m x --patch p.diff"));
		expect(faults).toEqual([]);
	});

	it("allows a --patch file whose landing keeps the caller a neighbour's hunk deletes on disk (#2894)", () => {
		untracked("scripts/check-new.js", "// new\n");
		untracked("scripts/check-new.test.ts", "// covered\n");
		fs.writeFileSync(
			path.join(repo, "scripts", "wire.sh"),
			"#!/usr/bin/env bash\nnode scripts/check-new.js\necho kept\necho a\n",
		);
		git(repo, "add", "--", "scripts/wire.sh");
		git(repo, "-c", "core.hooksPath=/dev/null", "commit", "-qm", "wire");
		fs.writeFileSync(
			path.join(repo, "scripts", "wire.sh"),
			"#!/usr/bin/env bash\necho kept\necho b\n",
		);
		patchCreating([
			"scripts/check-new.js",
			"scripts/check-new.test.ts",
			"scripts/wire.sh",
		]);
		const at = path.join(repo, "p.diff");
		fs.writeFileSync(
			at,
			fs
				.readFileSync(at, "utf8")
				.replace(/@@[^\n]*@@[^\n]*\n-node scripts\/check-new\.js\n/, ""),
		);
		expect(run("node scripts/commit-paths.js -m x --patch p.diff").denied).toBe(
			false,
		);
		expect(faults).toEqual([]);
	});

	it("reads a path named whole as well as patched from its disk copy, which commit-paths.js adds last", () => {
		untracked("scripts/check-new.js", "// new\n");
		untracked("scripts/check-new.test.ts", "// covered\n");
		twoHunkWire();
		patchCreating([
			"scripts/check-new.js",
			"scripts/check-new.test.ts",
			"scripts/wire.sh",
		]);
		dropCallerHunk();
		expect(
			run("node scripts/commit-paths.js -m x --patch p.diff -- scripts/wire.sh")
				.denied,
		).toBe(false);
	});

	it("allows, logged, a --patch file git cannot apply to HEAD", () => {
		untracked("scripts/check-new.js", "// new\n");
		fs.writeFileSync(
			path.join(repo, "p.diff"),
			"diff --git a/scripts/none.js b/scripts/none.js\n--- a/scripts/none.js\n+++ b/scripts/none.js\n@@ -1 +1 @@\n-x\n+y\n",
		);
		expect(run("node scripts/commit-paths.js -m x --patch p.diff").denied).toBe(
			false,
		);
		expect(readFaultReasons()).toEqual([
			`could not read the --patch file of a commit-paths.js call in ${repo}, or apply it to HEAD — the files it carries were left unjudged`,
		]);
	});

	it("judges a commit made in a linked worktree", () => {
		const wt = path.join(dir, "wt");
		git(repo, "worktree", "add", "-q", wt);
		fs.writeFileSync(path.join(wt, "scripts", "check-new.js"), "// new\n");
		refusesCheckNew(run(viaScript("scripts/check-new.js"), wt));
	});

	it("leaves alone a path git ignores, which it will not commit", () => {
		fs.writeFileSync(path.join(repo, ".gitignore"), "scripts/check-new.js\n");
		fs.writeFileSync(path.join(repo, "scripts", "check-new.js"), "// new\n");
		expect(run(viaScript("scripts/check-new.js")).denied).toBe(false);
	});

	it("leaves --tree alone, which commits nothing", () => {
		add("scripts/check-new.js", "// new\n");
		expect(
			run("node scripts/commit-paths.js --tree -- scripts/check-new.js").denied,
		).toBe(false);
	});
});
