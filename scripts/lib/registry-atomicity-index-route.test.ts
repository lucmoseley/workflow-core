// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { initGitRepo } from "./git-fixture.ts";
import {
	add,
	atomicityPerCase,
	commit,
	dir,
	edit,
	git,
	hooksFileFor,
	repo,
	run,
} from "./registry-atomicity-testkit.ts";

atomicityPerCase();

describe("what it leaves alone", () => {
	it("says nothing about a commit touching neither class", () => {
		edit("a.md", "changed\n");
		expect(run(commit("a.md")).denied).toBe(false);
	});

	it("says nothing about a checker already committed at HEAD", () => {
		edit("scripts/check-existing.js", "// touched\n");
		expect(run(commit("scripts/check-existing.js")).denied).toBe(false);
	});

	it("stands down mid-rebase, where the commit's contents were chosen earlier", () => {
		add("scripts/check-new.js", "// new\n");
		fs.mkdirSync(path.join(repo, ".git", "rebase-merge"), { recursive: true });
		expect(run(commit("scripts/check-new.js")).denied).toBe(false);
	});

	it("says nothing about a git command that is not a commit", () => {
		add("scripts/check-new.js", "// new\n");
		expect(run("git status -- scripts/check-new.js").denied).toBe(false);
	});

	it("judges another repository not at all", () => {
		const other = path.join(dir, "other");
		initGitRepo(other, path.join(dir, "no-hooks"));
		fs.mkdirSync(path.join(other, "scripts"), { recursive: true });
		fs.writeFileSync(path.join(other, "scripts", "check-new.js"), "// new\n");
		git(other, "add", "-N", "--", "scripts/check-new.js");
		expect(run(commit("scripts/check-new.js"), other).denied).toBe(false);
	});
});

describe("the index route", () => {
	it("reads the staged set when the commit names no pathspec", () => {
		add("scripts/check-new.js", "// new\n");
		git(repo, "add", "--", "scripts/check-new.js");
		const v = run('git commit -m "x"');
		expect(v.denied).toBe(true);
		expect(v.reason).toContain("scripts/check-new.js");
	});

	const bare = 'git commit -m "x"';

	it("refuses when the wiring is on disk but left out of the index", () => {
		add("scripts/check-new.js", "// new\n");
		add("scripts/check-new.test.ts", "// covered\n");
		edit(
			"scripts/checker-registrations.test.ts",
			"const CALLED_ELSEWHERE = {};\n// touched\n",
		);
		git(
			repo,
			"add",
			"--",
			"scripts/check-new.js",
			"scripts/check-new.test.ts",
			"scripts/checker-registrations.test.ts",
		);
		edit(
			"scripts/checker-registrations.test.ts",
			'const CALLED_ELSEWHERE = { "check-new.js": "hand-only (#1)" };\n',
		);
		const v = run(bare);
		expect(v.denied).toBe(true);
		expect(v.reason).toContain("no caller");
	});

	it("allows when the wiring is in the index but has since left the disk", () => {
		add("scripts/check-new.js", "// new\n");
		add("scripts/check-new.test.ts", "// covered\n");
		edit(
			"scripts/checker-registrations.test.ts",
			'const CALLED_ELSEWHERE = { "check-new.js": "hand-only (#1)" };\n',
		);
		git(
			repo,
			"add",
			"--",
			"scripts/check-new.js",
			"scripts/check-new.test.ts",
			"scripts/checker-registrations.test.ts",
		);
		edit(
			"scripts/checker-registrations.test.ts",
			"const CALLED_ELSEWHERE = {};\n",
		);
		expect(run(bare).denied).toBe(false);
	});

	it("reads the sibling test out of the index, not off the disk", () => {
		add("scripts/check-new.test.ts", "// covered\n");
		git(repo, "add", "--", "scripts/check-new.test.ts");
		git(repo, "commit", "-qm", "a sibling test, no checker yet");
		add("scripts/check-new.js", "// new\n");
		edit(
			"scripts/checker-registrations.test.ts",
			'const CALLED_ELSEWHERE = { "check-new.js": "hand-only (#1)" };\n',
		);
		git(
			repo,
			"add",
			"--",
			"scripts/check-new.js",
			"scripts/checker-registrations.test.ts",
		);
		git(repo, "rm", "-q", "--cached", "--", "scripts/check-new.test.ts");
		const v = run(bare);
		expect(v.denied).toBe(true);
		expect(v.reason).toContain("no sibling test");
	});

	it("diffs the hook list against the staged hooks.json", () => {
		edit("self-plugin/hooks/hooks.json", hooksFileFor([]));
		git(repo, "add", "--", "self-plugin/hooks/hooks.json");
		edit(
			"self-plugin/hooks/hooks.json",
			hooksFileFor(["scripts/guard-existing.sh"]),
		);
		const v = run(bare);
		expect(v.denied).toBe(true);
		expect(v.reason).toContain("No longer run");
		expect(v.reason).toContain("scripts/guard-existing.sh");
	});

	it("judges the needle corpus by the staged copy of a printer", () => {
		const printer = path.join(repo, "scripts", "guard-existing.sh");
		fs.writeFileSync(printer, '#!/usr/bin/env bash\necho "the old wording"\n');
		fs.writeFileSync(
			path.join(repo, "scripts", "guard-fire-needles.json"),
			`${JSON.stringify(
				{
					guards: {
						"guard-existing.sh": {
							needles: [{ id: "n1", text: "the old wording" }],
						},
					},
				},
				null,
				2,
			)}\n`,
		);
		git(repo, "commit", "-qam", "a needle and its printer");
		fs.writeFileSync(printer, '#!/usr/bin/env bash\necho "the new wording"\n');
		git(repo, "add", "--", "scripts/guard-existing.sh");
		fs.writeFileSync(printer, '#!/usr/bin/env bash\necho "the old wording"\n');
		const v = run(bare);
		expect(v.denied).toBe(true);
		expect(v.reason).toContain("the old wording");
	});

	it("reads the staged copy of a printer from the top of the tree, wherever the commit runs", () => {
		const printer = path.join(repo, "scripts", "guard-existing.sh");
		fs.writeFileSync(printer, '#!/usr/bin/env bash\necho "the old wording"\n');
		fs.writeFileSync(
			path.join(repo, "scripts", "guard-fire-needles.json"),
			`${JSON.stringify({ guards: { "guard-existing.sh": { needles: [{ id: "n1", text: "the old wording" }] } } }, null, 2)}\n`,
		);
		git(repo, "commit", "-qam", "a needle and its printer");
		fs.writeFileSync(
			printer,
			'#!/usr/bin/env bash\necho "the old wording"\necho more\n',
		);
		git(repo, "add", "--", "scripts/guard-existing.sh");
		fs.writeFileSync(printer, '#!/usr/bin/env bash\necho "the new wording"\n');
		expect(run(bare, path.join(repo, ".husky")).denied).toBe(false);
	});

	it("reads the working tree for -a, which lands it", () => {
		add("scripts/check-new.js", "// new\n");
		add("scripts/check-new.test.ts", "// covered\n");
		edit(
			"scripts/checker-registrations.test.ts",
			"const CALLED_ELSEWHERE = {};\n// touched\n",
		);
		git(
			repo,
			"add",
			"--",
			"scripts/check-new.js",
			"scripts/check-new.test.ts",
			"scripts/checker-registrations.test.ts",
		);
		edit(
			"scripts/checker-registrations.test.ts",
			'const CALLED_ELSEWHERE = { "check-new.js": "hand-only (#1)" };\n',
		);
		expect(run('git commit -am "x"').denied).toBe(false);
		expect(run('git commit --all -m "x"').denied).toBe(false);
	});

	it("takes the sibling test the index does carry", () => {
		add("scripts/check-new.test.ts", "// covered\n");
		git(repo, "add", "--", "scripts/check-new.test.ts");
		git(repo, "commit", "-qm", "a sibling test, no checker yet");
		add("scripts/check-new.js", "// new\n");
		edit(
			"scripts/checker-registrations.test.ts",
			'const CALLED_ELSEWHERE = { "check-new.js": "hand-only (#1)" };\n',
		);
		git(
			repo,
			"add",
			"--",
			"scripts/check-new.js",
			"scripts/checker-registrations.test.ts",
		);
		expect(run(bare).denied).toBe(false);
	});

	it("allows the staged reword whose needle moves with it", () => {
		const printer = path.join(repo, "scripts", "guard-existing.sh");
		const needles = (text: string) =>
			`${JSON.stringify(
				{ guards: { "guard-existing.sh": { needles: [{ id: "n1", text }] } } },
				null,
				2,
			)}\n`;
		fs.writeFileSync(printer, '#!/usr/bin/env bash\necho "the old wording"\n');
		fs.writeFileSync(
			path.join(repo, "scripts", "guard-fire-needles.json"),
			needles("the old wording"),
		);
		git(repo, "commit", "-qam", "a needle and its printer");
		fs.writeFileSync(printer, '#!/usr/bin/env bash\necho "the new wording"\n');
		fs.writeFileSync(
			path.join(repo, "scripts", "guard-fire-needles.json"),
			needles("the new wording"),
		);
		git(
			repo,
			"add",
			"--",
			"scripts/guard-existing.sh",
			"scripts/guard-fire-needles.json",
		);
		expect(run(bare).denied).toBe(false);
	});

	it("sees a checker dropped with git rm --cached", () => {
		fs.writeFileSync(
			path.join(repo, "scripts", "checker-registrations.test.ts"),
			'const CALLED_ELSEWHERE = { "check-existing.js": "hand-only (#1)" };\n',
		);
		git(repo, "commit", "-qam", "allowlist it");
		git(repo, "rm", "-q", "--cached", "--", "scripts/check-existing.js");
		const v = run(bare);
		expect(v.denied).toBe(true);
		expect(v.reason).toContain("stays behind");
	});
});
