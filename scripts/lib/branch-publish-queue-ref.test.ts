// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import {
	branchPublishFixture,
	denial,
	dir,
	logs,
	shared,
	worktree,
} from "./branch-publish-testkit.ts";
import { mkDirOutsideRepo } from "./git-fixture.ts";
import { runCore } from "./guard-core-testkit.ts";
import { denyFires } from "./guard-fires-testkit.ts";
import { buildBashPayload } from "./pretool-guard-testkit.ts";
import { readRuleText } from "./rule-text.js";

branchPublishFixture();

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
		"f() { x=main; }; x=queue/q1; f && git push origin HEAD:$x &",
		"f() { x=main; }; x=queue/q1 && f && git push origin HEAD:$x &",
		"f() { x=main; }; c && x=queue/q1 && f && git push origin HEAD:$x &",
	])(
		"%s is refused, a ref a function rewrites in its own backgrounded list (#7488)",
		(command) => {
			expect(refusal(command)).toContain(
				"pushes to a ref this guard cannot read",
			);
		},
	);

	it.each([
		"git push origin HEAD:queue/q1",
		"git push origin HEAD:refs/heads/queue/q1",
		"git push -u origin HEAD:queue/q1",
	])("%s passes, a creation or fast-forward of its own ref", (command) => {
		expect(denial(command, own)).toBeNull();
	});

	it("passes its own ref that a function rewrites only behind a backgrounding & (#7488)", () => {
		expect(
			denial("x=queue/q1; f() { x=main; }; f & git push origin HEAD:$x", own),
		).toBeNull();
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
