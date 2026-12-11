// @vitest-environment node

import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import {
	branchPublishFixture,
	denial,
	elsewhere,
	logs,
	shared,
	worktree,
} from "./branch-publish-testkit.ts";
import { readRuleText } from "./rule-text.js";
import { dollarBrace } from "./sh-quote.mts";

branchPublishFixture();

describe("a push of a branch other than main or a queue ref is denied", () => {
	it.each([
		["git push origin feature-x", "feature-x"],
		["git push -u origin feature-x", "feature-x"],
		["git push origin +feature-x", "feature-x"],
		["git push origin HEAD:feature-y", "feature-y"],
		["git push origin main:refs/heads/other", "other"],
		["git push origin refs/heads/feature-x", "feature-x"],
		["git push origin never-created", "never-created"],
		["git -C ../wt push origin HEAD", "side"],
		["git push origin feature-x > out.txt 2>&1", "feature-x"],
		["git push origin feature-x 2>/dev/null", "feature-x"],
		["env X=1 git push origin feature-x", "feature-x"],
		["timeout 60 git push origin feature-x", "feature-x"],
		["command git push origin feature-x", "feature-x"],
		[`env -S 'flock /l -c "true\\ngit push origin feature-x"'`, "feature-x"],
	])("%s", (command, branch) => {
		const why = denial(command);
		expect(why).toContain(`a branch other than main, ${branch}`);
		expect(why).toContain(readRuleText("branch-publish"));
	});

	it("judges the push after a head bash expands to nothing (#7209)", () => {
		expect(denial("$u git push origin feature-x")).toContain(
			"a branch other than main, feature-x",
		);
	});

	it("judges `env -C` against the tree it moves to, as `git -C` is (#4009)", () => {
		expect(denial("env -C ../wt git push origin HEAD")).toContain(
			"a branch other than main, side",
		);
		expect(denial(`env -C ${shared} git push origin HEAD`, worktree)).toContain(
			"only the lander moves",
		);
	});

	it.each(["git push --all origin", "git push --mirror origin"])(
		"%s pushes every branch",
		(command) => {
			expect(denial(command)).toContain("pushes every local branch");
		},
	);

	it("denies a tag created earlier in the same command, and names the remedy (#1033)", () => {
		const why = denial("git tag rounds/x HEAD && git push origin rounds/x");
		expect(why).toContain("a branch other than main, rounds/x");
		expect(why).toContain("`refs/tags/<name>`");
	});

	it.each([
		["find . -exec git push origin feature-x \\;", "a branch other than main"],
		[
			"find . -execdir git push origin feature-x \\;",
			"a branch other than main",
		],
		["find . -execdir git push origin main \\;", "only the lander moves"],
		["find a.txt -execdir git push origin main \\;", "only the lander moves"],
		[
			"find . -newer -ok -execdir git push origin main \\;",
			"only the lander moves",
		],
	])("denies %s, the push find's exec action runs (#6855)", (command, why) => {
		expect(denial(command)).toContain(why);
	});

	it("denies a bare push from a worktree on a feature branch, naming the branch", () => {
		expect(denial("git push", worktree)).toContain(
			"the branch the tree is on, side",
		);
	});
});

describe("the sanctioned pushes pass", () => {
	it.each([
		"git push origin spike/x",
		"git push origin v1.2.3",
		"git push origin tag v1.2.3",
		"git push origin refs/tags/v9",
		"git push origin refs/tags/rounds/x",
		"git tag rounds/x HEAD && git push origin refs/tags/rounds/x",
		"git push --tags origin",
		"git push --follow-tags origin spike/x",
		"git push origin --delete feature-x",
		"git push origin :feature-x",
		"git push --dry-run origin feature-x",
		"git push --help",
		"git push origin spike/x 2>&1 | tail -4",
		"git push origin spike/x > out.txt 2>&1",
		"git push origin spike/x 2>/dev/null",
		"git push origin spike/x >out",
		'flock /l -c "true\ngit push origin spike/x"',
		'flock /l -c "true; git push origin spike/x"',
	])("%s", (command) => {
		expect(denial(command)).toBeNull();
	});

	it("passes a bare push from a detached worktree, which git refuses itself", () => {
		execFileSync("git", ["checkout", "-q", "--detach"], { cwd: worktree });
		expect(denial("git push", worktree)).toBeNull();
	});

	it("does not judge a push in another repo", () => {
		execFileSync("git", ["branch", "feature-x"], { cwd: elsewhere });
		expect(denial("git push origin feature-x", elsewhere)).toBeNull();
	});
});

describe("the fail-open record", () => {
	it("records a payload whose shape no longer carries what it reads", () => {
		expect(
			denial(
				"",
				shared,
				{},
				{
					session_id: "test",
					tool_name: "Bash",
					tool_input: {},
				},
			),
		).toBeNull();
		expect(logs.join("\n")).toMatch(/no command in payload/);
	});

	it("says nothing about an ordinary action it judged and passed", () => {
		expect(denial("git status")).toBeNull();
		expect(logs).toEqual([]);
	});

	it("records a push whose tree it cannot resolve, and allows it (mantahostels#147)", () => {
		expect(denial('git -C "$W" push origin feature-x')).toBeNull();
		expect(logs.join("\n")).toContain(
			"could not resolve the working tree for a git push — branch publish allowed unchecked",
		);
	});
});

describe("the push cases a mutant must not survive (#2792)", () => {
	it.each([
		['git push origin "$B"', "pushes to a ref this guard cannot read"],
		['git push origin --delete "$B"', "deletes a ref this guard cannot read"],
	])("refuses %s, recording nothing: it %s", (command, what) => {
		expect(denial(command)).toContain(what);
		expect(logs).toEqual([]);
	});
});

describe("a settled variable beside a brace stays as typed (#6827)", () => {
	it.each([
		[
			"b=main; git push origin :{x,$b}",
			"pushes to a ref this guard cannot read",
		],
		[
			`x=:; git push origin ${dollarBrace("x")}{x,main}`,
			"pushes to a ref this guard cannot read",
		],
		[
			`x=ma; git push origin :${dollarBrace("x")}{in,}`,
			"pushes to a ref this guard cannot read",
		],
		[
			"x=main; git push origin --delete {$x,y}",
			"deletes a ref this guard cannot read",
		],
		[
			`x=ma; git push -d origin ${dollarBrace("x")}{in,x}`,
			"deletes a ref this guard cannot read",
		],
	])("refuses %s: bash deletes main there, so it %s", (command, what) => {
		expect(denial(command)).toContain(what);
	});
});
