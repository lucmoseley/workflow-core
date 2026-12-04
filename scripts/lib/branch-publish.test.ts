// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderSessionRules } from "./adopter-skeleton.js";
import { stubGhScript } from "./gh-stub.ts";
import {
	defineTemplate,
	mkDirOutsideRepo,
	mkScratchDir,
	trioTemplate,
} from "./git-fixture.ts";
import { loadCores } from "./guard-core-load.js";
import { runCore } from "./guard-core-testkit.ts";
import { denyFires } from "./guard-fires-testkit.ts";
import { buildBashPayload } from "./pretool-guard-testkit.ts";
import { readRuleText } from "./rule-text.js";
import { shellQuote } from "./sh-quote.mts";

let dir: string;
let shared: string;
let worktree: string;
let elsewhere: string;
let logs: string[];

const template = defineTemplate(trioTemplate());

function denial(
	command: string,
	cwd = shared,
	env: Record<string, string> = {},
	payload: Record<string, unknown> = buildBashPayload(command, "test"),
): string | null {
	if (env.WFC_GH) vi.stubEnv("WFC_GH", env.WFC_GH);
	const r = runCore("guard-branch-publish", payload, {
		root: shared,
		cwd,
		env,
	});
	logs.push(...r.logs);
	if (!r.output) return null;
	expect(r.output.permissionDecision).toBe("deny");
	return r.output.permissionDecisionReason as string;
}

beforeEach(() => {
	dir = mkScratchDir("branch-publish-");
	shared = path.join(dir, "shared");
	worktree = path.join(dir, "wt");
	elsewhere = path.join(dir, "elsewhere");
	template.instantiate(dir);
	for (const branch of ["feature-x", "spike/x"])
		execFileSync("git", ["branch", branch], { cwd: shared });
	execFileSync("git", ["tag", "v1.2.3"], { cwd: shared });
	logs = [];
});

afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});

describe("a pull request is denied", () => {
	it.each([
		"gh pr create",
		"gh pr create --fill --base main",
		"gh pr new -t x -b y",
		"gh -R owner/repo pr create --fill",
		"gh pr -R owner/repo create --fill",
		'gh pr "create" --fill',
		"gh 'pr' create --fill",
		"timeout 30 gh pr create --fill",
		"/usr/bin/gh pr create",
		"git status && gh pr create --fill",
		"gh api repos/o/r/pulls -f title=x -f head=feature-x -f base=main",
		"gh api /repos/o/r/pulls --method POST --input body.json",
		"gh api -X POST repos/o/r/pulls",
		"gh api 'repos/o/r/pulls?x=y' -f title=x",
		"gh api graphql -f query='mutation { createPullRequest(input: {}) { clientMutationId } }'",
	])("%s", (command) => {
		const why = denial(command);
		expect(why).toContain("opens a pull request");
		expect(why).toContain(readRuleText("branch-publish"));
	});

	it.each([
		`a=(gh pr); "\${a[@]}" create --fill`,
		`a=(gh pr); ${"$"}{a[@]} create --fill`,
		`a=(gh pr); a+=(create); "\${a[@]}"`,
		`a=(gh pr); eval "\${a[@]}" create --fill`,
		'x="gh pr create --fill"; $x',
		'x="gh pr create --fill"; eval "$x"',
		'eval "gh pr create --fill"',
		'x="gh pr create --fill"; bash -c "$x"',
	])("%s, a command held in an array or a variable (#6818)", (command) => {
		expect(denial(command)).toContain("opens a pull request");
	});

	it.each([
		`x="gh pr create --fill"; eval '$x'`,
		`a=(gh pr); eval '"\${a[@]}" create --fill'`,
		`x="gh pr create --fill"; eval 'eval "$x"'`,
		`x="gh pr create --fill" eval '$x'`,
		`x="gh pr view 1"; x=gh y=$x eval '$y pr create --fill'`,
		`x="gh pr view 1"; eval 'x="gh pr create --fill"; $x'`,
		`x=1; eval 'x="gh pr create --fill"; $x'`,
		`a=(1); eval 'a=(gh pr); "\${a[@]}" create --fill'`,
		`x=$(date); eval 'x="gh pr create --fill"; $x'`,
		`x="gh pr view 1"; eval "x=\\"gh pr create --fill\\"; \\$x"`,
		`x="gh pr view 1"; eval 'eval "x=\\"gh pr create --fill\\"; \\$x"'`,
	])("%s, eval text reading the outer shell's variables (#6828)", (command) => {
		expect(denial(command)).toContain("opens a pull request");
	});

	it.each([
		`bash -c 'x="gh pr create --fill"; $x'`,
		`bash -c "x=gh; \\$x pr create --fill"`,
		`bash -c 'bash -c "x=\\"gh pr create --fill\\"; \\$x"'`,
		"bash <<'OUT'\nx='gh pr create --fill'; $x\nOUT",
		`flock /tmp/l -c 'x="gh pr create --fill"; $x'`,
	])("%s, a shell script reading its own assignments (#6840)", (command) => {
		expect(denial(command)).toContain("opens a pull request");
	});

	it.each([
		`a=(gh pr create); x="\${a[*]}"; $x`,
		`a=(gh pr create); x=${"$"}{a[*]}; eval "$x"`,
	])("%s, a command copied from an array into a scalar (#6832)", (command) => {
		expect(denial(command)).toContain("opens a pull request");
	});

	it.each([
		'read IFS <<< ""; x="gh pr create --fill"; $x',
		`read IFS; a=(gh pr create); ${"$"}{a[@]}`,
	])(
		"%s, a split head under an IFS the walk lost track of (#6832)",
		(command) => {
			expect(denial(command)).toContain("opens a pull request");
		},
	);

	it("bash fed gh pr create by a heredoc (#6689)", () => {
		const why = denial("bash <<OUT\ngh pr create --fill\nOUT");
		expect(why).toContain("opens a pull request");
		expect(why).toContain(readRuleText("branch-publish"));
	});
});

describe("a merge of a Dependabot pull request is denied with the Dependabot rule (#2020)", () => {
	const ghAnswering = (verdict: string) =>
		stubGhScript(
			dir,
			`#!/bin/sh\necho "$PWD: $*" >> ${shellQuote(dir)}/gh-calls\n${verdict}\n`,
		).env;
	const readCalls = () =>
		fs.existsSync(`${dir}/gh-calls`)
			? fs.readFileSync(`${dir}/gh-calls`, "utf8")
			: "";

	it.each([
		"gh pr merge dependabot/npm_and_yarn/next-16.3.8 --squash",
		"gh pr merge 'dependabot/github_actions/x' --auto",
	])("%s, from the branch named alone", (command) => {
		const why = denial(command, shared, ghAnswering("exit 1"));
		expect(why).toContain("merges a Dependabot pull request");
		expect(why).toContain(readRuleText("dependabot-merge"));
		expect(readCalls()).toBe("");
	});

	it.each([
		["gh pr merge 12 --squash", "pr view 12 --json"],
		["gh -R o/r pr merge 12", "pr view 12 -R o/r --json"],
		["gh --repo=o/r pr merge 12", "pr view 12 -R o/r --json"],
		["gh -Ro/r pr merge 12", "pr view 12 -R o/r --json"],
		["gh pr -R o/r merge 12", "pr view 12 -R o/r --json"],
		["gh pr --repo=o/r merge 12", "pr view 12 -R o/r --json"],
		[`gh "-Ro/r" pr merge 12`, "pr view 12 -R o/r --json"],
		["gh \\-Ro/r pr merge 12", "pr view 12 -R o/r --json"],
		[`gh pr "--repo=o/r" merge 12`, "pr view 12 -R o/r --json"],
		["gh pr merge -b 'a body' 12 --repo o/r", "pr view 12 -R o/r --json"],
		["gh pr merge --squash", "pr view --json"],
		[
			"timeout 30 gh pr merge https://github.com/o/r/pull/3",
			"pr view https://github.com/o/r/pull/3 --json",
		],
	])("%s, from the PR gh pr view reads as Dependabot's", (command, view) => {
		const why = denial(command, shared, ghAnswering("echo true"));
		expect(why).toContain(readRuleText("dependabot-merge"));
		expect(readCalls()).toContain(view);
	});

	it("looks the PR up from the directory the command runs in", () => {
		denial(
			`cd ${elsewhere} && gh pr merge 12`,
			shared,
			ghAnswering("echo true"),
		);
		expect(readCalls()).toContain(`${elsewhere}: pr view 12`);
	});

	it("looks the PR up from the directory a heredoc-fed shell runs it in (#6689)", () => {
		denial(
			`bash <<OUT\ncd ${elsewhere} && gh pr merge 12\nOUT`,
			shared,
			ghAnswering("echo true"),
		);
		expect(readCalls()).toContain(`${elsewhere}: pr view 12`);
	});

	it("looks the PR up from the directory a wrapper runs a -c script in (#6840)", () => {
		denial(
			`env -C ${elsewhere} bash -c 'x=gh; $x pr merge 12'`,
			shared,
			ghAnswering("echo true"),
		);
		expect(readCalls()).toContain(`${elsewhere}: pr view 12`);
		expect(readCalls()).not.toContain(`${shared}: pr view 12`);
	});

	it("reads a -c script's first command's own prefix as that command's alone (#6840)", () => {
		const why = denial(
			`bash -c 'GH_REPO=o/r true; gh pr merge 12'`,
			shared,
			ghAnswering("echo true"),
		);
		expect(why).toContain(readRuleText("dependabot-merge"));
	});

	it.each([
		"gh pr merge 12 --squash",
		"gh pr merge --disable-auto 12",
		"gh pr merge --help",
		"echo gh pr merge 12",
	])("%s passes silently where it is not Dependabot's merge", (command) => {
		expect(denial(command, shared, ghAnswering("echo false"))).toBeNull();
		expect(logs).toEqual([]);
	});

	it.each([
		["gh pr merge 12", "could not be looked up", "exit 1"],
		["GH_REPO=o/r gh pr merge 12", "GH_REPO override", "echo true"],
		[
			"GH_REPO=o/r gh -R a/b pr merge 12 --repo=",
			"GH_REPO override",
			"echo true",
		],
		['gh pr merge "$N"', "unreadable pr merge selector", "echo true"],
		[`GH_REPO=o/r bash -c 'gh pr merge 12'`, "GH_REPO override", "echo true"],
		[
			`env GH_REPO=o/r bash -c 'x=gh; $x pr merge 12'`,
			"GH_REPO override",
			"echo true",
		],
		[`GH_REPO=o/r eval 'gh pr merge 12'`, "GH_REPO override", "echo true"],
		[
			`s="gh pr merge 12"; GH_REPO=o/r bash -c "$s"`,
			"GH_REPO override",
			"echo true",
		],
		[
			`cd "$d" && bash -c 'x=gh; $x pr merge 12'`,
			"unknown directory",
			"echo true",
		],
		[
			`env -C "$d" bash -c 'x=gh; $x pr merge 12'`,
			"unknown directory",
			"echo true",
		],
	])("allows %s unlooked-up, and records it", (command, record, verdict) => {
		expect(denial(command, shared, ghAnswering(verdict))).toBeNull();
		expect(logs.join("\n")).toContain(record);
	});
});

describe("what it leaves alone on gh", () => {
	it.each([
		"gh pr list --state all",
		`a=(gh pr); "\${a[@]}" list`,
		'eval "gh pr view 12"',
		`x="gh pr view 12"; eval '$x'`,
		`x="gh pr create --fill"; eval "echo \\$x"`,
		`x="gh pr create --fill"; bash -c '$x'`,
		`bash -c 'x="gh pr view 1"; $x'`,
		`x="gh pr create --fill"; x+=" --help" eval '$x'`,
		"gh pr view 12",
		"gh pr create --help",
		"gh api repos/o/r/pulls",
		"gh api repos/o/r/pulls --jq '.[].title'",
		"gh api repos/o/r/pulls/3/comments -f body=x",
		"gh api graphql -f query='{ viewer { login } }'",
		"gh issue create -t x -b y",
		"echo gh pr create",
		"grep -n 'gh pr create' CLAUDE.md",
	])("%s", (command) => {
		expect(denial(command)).toBeNull();
	});
});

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

describe("a session pushes its own queue ref (#4458)", () => {
	let own: string;
	const Own = "queue/q1";
	beforeEach(() => {
		own = path.join(shared, ".claude", "worktrees", "q1");
		execFileSync("git", ["worktree", "add", "-q", "--detach", own], {
			cwd: shared,
		});
	});

	const refusal = (command: string) => {
		const why = denial(command, own);
		expect(why).toContain(`Your session's queue ref is \`${Own}\``);
		expect(why).toContain(`git push origin HEAD:refs/heads/${Own}`);
		expect(why).toContain(readRuleText("queue-ref"));
		return why;
	};

	it.each([
		['git push origin "HEAD:$R"', "pushes to a ref this guard cannot read"],
		['git push origin --delete "$R"', "deletes a ref this guard cannot read"],
	])(
		"%s is refused, naming its own ref, and records nothing (#5235)",
		(command, what) => {
			expect(refusal(command)).toContain(what);
			expect(logs).toEqual([]);
		},
	);

	it.each([
		"git push origin HEAD:queue/q1",
		"git push origin HEAD:refs/heads/queue/q1",
		"git push -u origin HEAD:queue/q1",
	])("%s passes, a creation or fast-forward of its own ref", (command) => {
		expect(denial(command, own)).toBeNull();
	});

	it.each([
		[
			"git push origin HEAD:queue/other",
			"`queue/other`, another session's queue ref",
		],
		[
			"git push origin HEAD:queue/q1-x",
			"`queue/q1-x`, another session's queue ref",
		],
		[
			"git push origin HEAD:queue/q1/x",
			"`queue/q1/x`, another session's queue ref",
		],
		["git push -f origin HEAD:queue/q1", "force-pushes `queue/q1`"],
		["git push origin +HEAD:queue/q1", "force-pushes `queue/q1`"],
		[
			"git push --force-with-lease origin HEAD:queue/q1",
			"force-pushes `queue/q1`",
		],
		["git push -f origin HEAD:queue/other", "another session's queue ref"],
		["git push origin --delete queue/q1", "deletes the queue ref `queue/q1`"],
		["git push origin :queue/other", "deletes the queue ref `queue/other`"],
		[
			"git push origin :refs/heads/queue/q1",
			"deletes the queue ref `queue/q1`",
		],
		[
			"git push origin HEAD:lander/batch-0",
			"pushes to `lander/batch-0`, which only the lander writes",
		],
		[
			"git push -f origin HEAD:lander/iso-1",
			"pushes to `lander/iso-1`, which only the lander writes",
		],
		[
			"git push origin --delete lander/batch-0",
			"deletes `lander/batch-0`, which only the lander writes",
		],
		[
			"git push origin HEAD:dropped/q1",
			"pushes to `dropped/q1`, which only the lander writes",
		],
		[
			"git push origin :dropped/other",
			"deletes `dropped/other`, which only the lander writes",
		],
	])("%s is denied: %s", (command, what) => {
		expect(refusal(command)).toContain(what);
	});

	it("names the launch, and no queue ref, for a queue push from outside a worktree", () => {
		for (const cwd of [shared, worktree]) {
			const why = denial("git push origin HEAD:queue/q1", cwd);
			expect(why).toContain(
				"This pushes to the queue ref `queue/q1` from outside a worktree",
			);
			expect(why).toContain("so it has no queue ref");
			expect(why).toContain("start-session.sh <session-name>`");
			expect(why).not.toContain("Your session's queue ref");
		}
		expect(denial("git push origin HEAD:lander/batch-0")).toContain(
			"start-session.sh <session-name>`",
		);
	});

	it("reads a session whose tree git cannot resolve as one with no queue ref, refusing all the same", () => {
		const nowhere = mkDirOutsideRepo("branch-publish-nowhere-");
		try {
			for (const [command, what] of [
				[
					`git -C ${own} push origin HEAD:queue/q1`,
					"This pushes to the queue ref `queue/q1` from outside a worktree",
				],
				[
					`git -C ${own} push origin HEAD:lander/batch-0`,
					"pushes to `lander/batch-0`, which only the lander writes",
				],
				[
					`git -C ${own} push origin --delete queue/q1`,
					"deletes the queue ref `queue/q1`",
				],
			]) {
				const why = denial(command, nowhere);
				expect(why).toContain(what);
				expect(why).toContain("so it has no queue ref");
				expect(why).toContain(readRuleText("queue-ref"));
			}
		} finally {
			fs.rmSync(nowhere, { recursive: true, force: true });
		}
	});

	it.each([
		"git push origin spike/x",
		"git push origin -f spike/x",
		"git push origin v1.2.3",
		"git push origin refs/heads/main:refs/tags/queue/q2",
		"git push origin --delete feature-x",
	])("%s passes from the worktree", (command) => {
		expect(denial(command, own)).toBeNull();
	});

	it.each([
		["git push origin HEAD:main", "branch-publish"],
		["git push origin feature-x", "branch-publish"],
	])(
		"%s is refused from the worktree, naming its own queue ref",
		(command, rule) => {
			const why = denial(command, own);
			expect(why).toContain(`Your session's queue ref is \`${Own}\``);
			expect(why).toContain(`git push origin HEAD:refs/heads/${Own}`);
			expect(why).toContain(readRuleText(rule));
		},
	);

	it.each([
		["git push --force origin main", "This force-pushes `main`"],
		["git push origin +HEAD:main", "This force-pushes `main`"],
		["git push origin --delete main", "This deletes `main` on the remote"],
		["git push origin :main", "This deletes `main` on the remote"],
	])(
		"%s is refused from the worktree with the remote-rewind rule, naming its own queue ref",
		(command, what) => {
			const why = denial(command, own);
			expect(why).toContain(what);
			expect(why).toContain(`Your session's queue ref is \`${Own}\``);
			expect(why).toContain(readRuleText("main-remote-rewind"));
			expect(why).not.toContain(readRuleText("main-rewind"));
		},
	);

	it("counts a rewind of main once, under its own needle", () => {
		expect(
			denyFires(denial("git push --force origin main", own) as string),
		).toEqual(["guard:guard-dispatch.js/main-remote-rewind"]);
	});

	it.each([
		["git push --all origin", "This pushes every local branch"],
		["gh pr create --fill", "This opens a pull request"],
		[
			"gh api repos/o/r/pulls -f title=x",
			"This opens a pull request through the REST API",
		],
		[
			"gh api graphql -f query='mutation { createPullRequest }'",
			"This opens a pull request through the GraphQL API",
		],
	])(
		"%s is refused from the worktree, naming its own queue ref",
		(command, what) => {
			const why = denial(command, own);
			expect(why).toContain(what);
			expect(why).toContain(`Your session's queue ref is \`${Own}\``);
			expect(why).toContain(readRuleText("branch-publish"));
		},
	);

	it("lets a push to its own queue ref through when the host is reached through a symlink", () => {
		const link = path.join(dir, "shared-link");
		fs.symlinkSync(shared, link);
		const r = runCore(
			"guard-branch-publish",
			buildBashPayload("git push origin HEAD:queue/q1", "test"),
			{ root: link, cwd: own, env: {} },
		);
		expect(r.output).toBeFalsy();
	});
});

describe("an adopter", () => {
	it("is handed the rule by the guard, not its rendered session rules", () => {
		const text = renderSessionRules({
			modules: [],
			founder: "A Founder",
			pluginRoot: path.resolve(__dirname, "..", ".."),
		});
		expect(text).not.toContain("`rule:branch-publish`");
		expect(denial("gh pr create --fill")).toContain("NEVER A PULL REQUEST");
	});

	it("runs the core from the dispatcher's manifest, on Bash, failing closed", () => {
		const row = loadCores("PreToolUse").find(
			(c) => c.name === "guard-branch-publish",
		);
		expect(row).toMatchObject({ tools: "Bash", failure: "closed" });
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

describe("the cases a mutant must not survive (#2792)", () => {
	const ghAnswering = (verdict: string) =>
		stubGhScript(
			dir,
			`#!/bin/sh\necho "$PWD: $*" >> ${shellQuote(dir)}/gh-calls\n${verdict}\n`,
		).env;
	const readCalls = () =>
		fs.existsSync(`${dir}/gh-calls`)
			? fs.readFileSync(`${dir}/gh-calls`, "utf8")
			: "";
	const noRules = () => {
		vi.stubEnv("WFC_RULES_DIR", path.join(dir, "no-rules"));
		vi.stubEnv("WFC_RULES_FALLBACK_DIR", path.join(dir, "no-rules"));
	};

	it.each([
		['git push origin "$B"', "pushes to a ref this guard cannot read"],
		['git push origin --delete "$B"', "deletes a ref this guard cannot read"],
	])("refuses %s, recording nothing: it %s", (command, what) => {
		expect(denial(command)).toContain(what);
		expect(logs).toEqual([]);
	});

	it.each([
		"git push origin --delete refs/heads/main",
		"git push origin :refs/heads/main",
	])("%s is denied as a deletion of main", (command) => {
		expect(denial(command)).toContain("deletes `main` on the remote");
	});

	it("reads a -R stuck on between pr and its verb", () => {
		denial("gh pr -Ro/r merge 12", shared, ghAnswering("echo true"));
		expect(readCalls()).toContain("pr view 12 -R o/r --json");
	});

	it("takes merge's own --repo over the one before pr", () => {
		denial(
			"gh -R a/b pr merge 12 --repo o/r",
			shared,
			ghAnswering("echo true"),
		);
		expect(readCalls()).toContain("pr view 12 -R o/r --json");
	});

	it("runs the lookup with exactly the argv the verdict needs", () => {
		const { env } = stubGhScript(
			dir,
			`#!/bin/sh\nprintf '%s\\n' "$*" > ${shellQuote(dir)}/gh-calls\necho true\n`,
		);
		denial("gh pr merge 12", shared, env);
		expect(readCalls()).toBe(
			`pr view 12 --json headRefName,author --jq (.headRefName | startswith("dependabot/")) or (.author.login | test("^(app/)?dependabot(\\\\[bot\\\\])?$"))\n`,
		);
	});

	it("passes --disable-auto even where the PR is Dependabot's, looking nothing up", () => {
		expect(
			denial("gh pr merge --disable-auto 12", shared, ghAnswering("echo true")),
		).toBeNull();
		expect(readCalls()).toBe("");
	});

	it.each([
		['gh pr merge 12 -R "$R"', "unreadable pr merge repo"],
		['cd "$D" && gh pr merge 12', "pr merge in an unknown directory"],
	])("allows %s unlooked-up, and records it as %s", (command, record) => {
		expect(denial(command, shared, ghAnswering("echo true"))).toBeNull();
		expect(logs).toEqual([`${record} — merge allowed unchecked`]);
		expect(readCalls()).toBe("");
	});

	it("denies a POST to pulls carried by --input alone", () => {
		expect(denial("gh api repos/o/r/pulls --input body.json")).toContain(
			"through the REST API",
		);
	});

	it.each([
		"gh api -X post repos/o/r/pulls",
		"gh api repos/o/r/pulls -f title=x stray",
	])(
		"%s is denied: the method in any case, the endpoint the first bare word",
		(command) => {
			expect(denial(command)).toContain("through the REST API");
		},
	);

	it("passes a merge whose lookup answers nothing, recording nothing", () => {
		expect(denial("gh pr merge 12", shared, ghAnswering("true"))).toBeNull();
		expect(logs).toEqual([]);
	});

	it("reads the PR from merge's first bare word", () => {
		expect(
			denial("gh pr merge 12 dependabot/x", shared, ghAnswering("echo false")),
		).toBeNull();
		expect(readCalls()).toContain("pr view 12 --json");
	});

	it.each([
		[
			"git push origin feature-x && git push origin feature-y",
			"This publishes a branch other than main, feature-x: git push origin feature-x ",
		],
		[
			"gh pr create && gh api -X POST repos/o/r/pulls",
			"This opens a pull request: gh pr create ",
		],
	])("names the first of two refusals in %s", (command, first) => {
		expect(denial(command)?.split("\n")[0]).toBe(first);
	});

	it("passes a GET to pulls that carries a field", () => {
		expect(denial("gh api -X GET repos/o/r/pulls -f state=open")).toBeNull();
	});

	it("shows a quoted word masked and the segment unpadded in the refusal", () => {
		expect(
			denial('git status && gh pr create --title "x y"')?.split("\n")[0],
		).toBe('This opens a pull request: gh pr create --title "…"');
	});

	it("judges every push before any gh call, as the bash guard's walks ran", () => {
		expect(
			denial("gh pr create --fill && git push origin feature-x"),
		).toContain("a branch other than main, feature-x");
	});

	it("records nothing a walk meets after the refusal", () => {
		expect(
			denial('git push origin feature-x && git -C "$W" push'),
		).not.toBeNull();
		expect(logs).toEqual([]);
	});

	it.each([
		[
			"gh pr create",
			"This opens a pull request: gh pr create\n\nThis session runs outside a worktree under SHARED/.claude/worktrees/, so it has no queue ref. Launch it in its own worktree with `scripts/start-session.sh <session-name>`, which cuts `.claude/worktrees/<session-name>/` and starts the session there; its queue ref is then `queue/<session-name>`.\n\nWork lands through your session's queue ref — never a push to `main`, no other branch on the remote, and never a pull request; the rule could not be read from docs/agents/rules/branch-publish.txt. Restore that file from origin/main, or revert the change that removed it, then read it before doing anything else.",
		],
		[
			"git push origin main",
			"This pushes to main, which only the lander moves: git push origin main\n\nThis session runs outside a worktree under SHARED/.claude/worktrees/, so it has no queue ref. Launch it in its own worktree with `scripts/start-session.sh <session-name>`, which cuts `.claude/worktrees/<session-name>/` and starts the session there; its queue ref is then `queue/<session-name>`.\n\nWork lands through your session's queue ref — never a push to `main`, no other branch on the remote, and never a pull request; the rule could not be read from docs/agents/rules/branch-publish.txt. Restore that file from origin/main, or revert the change that removed it, then read it before doing anything else.",
		],
		[
			"git push origin HEAD:lander/batch-0",
			"This pushes to `lander/batch-0`, which only the lander writes: git push origin HEAD:lander/batch-0\n\nThis session runs outside a worktree under SHARED/.claude/worktrees/, so it has no queue ref. Launch it in its own worktree with `scripts/start-session.sh <session-name>`, which cuts `.claude/worktrees/<session-name>/` and starts the session there; its queue ref is then `queue/<session-name>`.\n\nPush your work to your session's own queue ref, a creation or a fast-forward, never forced; the rule could not be read from docs/agents/rules/queue-ref.txt. Restore that file from origin/main, or revert the change that removed it, then read it before doing anything else.",
		],
		[
			"git push --force origin main",
			"This force-pushes `main`: git push --force origin main\n\nThis session runs outside a worktree under SHARED/.claude/worktrees/, so it has no queue ref. Launch it in its own worktree with `scripts/start-session.sh <session-name>`, which cuts `.claude/worktrees/<session-name>/` and starts the session there; its queue ref is then `queue/<session-name>`.\n\nOnly the queue lander moves `main`, and never backwards; the rule could not be read from docs/agents/rules/main-remote-rewind.txt. Restore that file from origin/main, or revert the change that removed it, then read it before doing anything else.",
		],
		[
			"gh pr merge dependabot/x",
			"This merges a Dependabot pull request: gh pr merge dependabot/x\n\nNever merge a Dependabot pull request; the rule could not be read from docs/agents/rules/dependabot-merge.txt. Restore that file from origin/main, or revert the change that removed it, then read it before doing anything else.",
		],
	])(
		"still refuses %s where the store cannot give its rule, naming the file",
		(command, reason) => {
			noRules();
			expect(denial(command)).toBe(reason.replace("SHARED", shared));
		},
	);
});
