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

describe("a force-push or deletion of main is denied with the rewind rule", () => {
	it.each([
		["git push --force", "force-pushes `main`"],
		["git push -f origin main", "force-pushes `main`"],
		["git push -uf origin main", "force-pushes `main`"],
		["git push --force-with-lease origin main", "force-pushes `main`"],
		["git push --force-with-lease=main:abc origin main", "force-pushes `main`"],
		["git push origin +main", "force-pushes `main`"],
		["git push origin +HEAD:main", "force-pushes `main`"],
		["git push origin +feature-x:refs/heads/main", "force-pushes `main`"],
		["git -C ../wt push -f origin HEAD:main", "force-pushes `main`"],
		["git push origin :main", "deletes `main` on the remote"],
		["git push origin --delete main", "deletes `main` on the remote"],
		["git push --force-w origin main", "force-pushes `main`"],
		["git push --force-with=x origin main", "force-pushes `main`"],
		["git push origin --dele main", "deletes `main` on the remote"],
		["git push origin :heads/main", "deletes `main` on the remote"],
		["git push -f origin HEAD:heads/main", "force-pushes `main`"],
		[
			'flock /l -c "true\ngit push origin :main"',
			"deletes `main` on the remote",
		],
		[
			'flock /l -c "true; git push origin :main"',
			"deletes `main` on the remote",
		],
		['flock /l -c "true\ngit push --force origin main"', "force-pushes `main`"],
		['flock /l -c "true; git push --force origin main"', "force-pushes `main`"],
	])("%s is denied, naming that it %s", (command, what) => {
		const why = denial(command);
		expect(why).toContain(what);
		expect(why).toContain("force-push to `main`");
		expect(why).toContain(readRuleText("main-remote-rewind"));
	});

	it.each([
		"git push --force-with-lease --no-force-with-lease origin main",
		"git push --force-w --no-force-w origin main",
		"git push origin HEAD:heads/main",
	])("%s, forced no longer, is denied as a push to main", (command) => {
		expect(denial(command)).toContain("only the lander moves");
	});

	it.each([
		"git push -f origin spike/x",
		"git push origin +spike/x",
		"git push --dry-run -f origin main",
		"git push origin --delete feature-x",
	])("%s passes", (command) => {
		expect(denial(command)).toBeNull();
	});
});

describe("work lands through queue refs, never a push to main (#4485)", () => {
	it.each([
		"git push",
		"git push origin",
		"git push origin main",
		"git push -u origin main",
		"git push origin HEAD",
		"git push origin HEAD:main",
		"git push origin feature-x:main",
		"git push origin refs/heads/main",
		"git push --follow-tags origin main",
		"git -C ../wt push origin HEAD:main",
		"git push origin main 2>&1 | tail -4",
		'flock /l -c "true\ngit push origin main"',
	])("%s is denied, as only the lander moves main", (command) => {
		const why = denial(command);
		expect(why).toContain("only the lander moves");
		expect(why).toContain("so it has no queue ref");
		expect(why).toContain(readRuleText("branch-publish"));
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
