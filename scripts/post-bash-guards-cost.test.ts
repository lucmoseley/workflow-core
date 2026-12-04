// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { callCost } from "./lib/call-cost-harness.js";
import {
	type CostFixture,
	defineCostFixture,
} from "./lib/hook-cost-testkit.ts";

const costFixture = defineCostFixture();

let fx: CostFixture;

beforeEach(() => {
	fx = costFixture("post-bash-cost-");
});

afterEach(() => {
	fs.rmSync(fx.dir, { recursive: true, force: true });
});

const guard = (script: string) =>
	callCost(path.join(__dirname, script), [], {
		cwd: fx.repo,
		env: fx.env,
		stdin: JSON.stringify({
			session_id: "sess-6015",
			transcript_path: path.join(fx.dir, "home", "transcript.jsonl"),
			cwd: fx.repo,
			hook_event_name: "PostToolUse",
			tool_name: "Bash",
			tool_input: { command: "ls" },
			tool_response: { stdout: "README.md\n", stderr: "" },
		}),
	});

// #6035
describe("the PostToolUse Bash guards' per-call cost on a plain call (#6015)", () => {
	it("costs record-issue-claim.js these modules and starts", () => {
		const r = guard("record-issue-claim.js");
		expect(r.stdout).toBe("");
		expect(r.modules).toEqual([
			"lib/ansi-c.js",
			"lib/assignment-word.js",
			"lib/body-file.js",
			"lib/caught.js",
			"lib/child-buffer.mts",
			"lib/deref.js",
			"lib/entry-input.js",
			"lib/file-read.js",
			"lib/gh-issue-ref.js",
			"lib/gh-recorder-host.js",
			"lib/git-alias.js",
			"lib/git-options.js",
			"lib/git-read-memo.js",
			"lib/git.js",
			"lib/guard-cores.js",
			"lib/guard-entry.js",
			"lib/home-path.js",
			"lib/hook-deadline.js",
			"lib/host-root.js",
			"lib/if-clause.js",
			"lib/issue-claim-hook.js",
			"lib/json-shape.mts",
			"lib/kit-context.js",
			"lib/main-checkout.js",
			"lib/outcome-error.js",
			"lib/read-fd.js",
			"lib/regex-group.mts",
			"lib/repo-path.js",
			"lib/review-suffix.js",
			"lib/shell-body-words.mts",
			"lib/shell-dirs.js",
			"lib/shell-lexer.js",
			"lib/shell-parse.js",
			"lib/shell-top-scopes.mts",
			"lib/shell-words.js",
			"lib/trim-run.mts",
			"lib/workflow-core-config.js",
			"record-issue-claim.js",
		]);
		expect(r.children).toEqual([]);
	});

	it("costs release-issue-claim.js these modules and starts", () => {
		const r = guard("release-issue-claim.js");
		expect(r.stdout).toBe("");
		expect(r.modules).toEqual([
			"lib/ansi-c.js",
			"lib/assignment-word.js",
			"lib/body-file.js",
			"lib/build-arbiter-command.js",
			"lib/caught.js",
			"lib/child-buffer.mts",
			"lib/deref.js",
			"lib/entry-input.js",
			"lib/file-read.js",
			"lib/gh-issue-ref.js",
			"lib/gh-recorder-host.js",
			"lib/git-alias.js",
			"lib/git-file.js",
			"lib/git-options.js",
			"lib/git-read-memo.js",
			"lib/git.js",
			"lib/guard-cores.js",
			"lib/guard-entry.js",
			"lib/home-path.js",
			"lib/hook-deadline.js",
			"lib/host-root.js",
			"lib/if-clause.js",
			"lib/is-under.mts",
			"lib/issue-claim-hook.js",
			"lib/json-shape.mts",
			"lib/kit-context.js",
			"lib/main-checkout.js",
			"lib/outcome-error.js",
			"lib/read-fd.js",
			"lib/regex-group.mts",
			"lib/repo-path.js",
			"lib/review-suffix.js",
			"lib/script-path.js",
			"lib/sh-quote.mts",
			"lib/shell-body-words.mts",
			"lib/shell-dirs.js",
			"lib/shell-lexer.js",
			"lib/shell-parse.js",
			"lib/shell-top-scopes.mts",
			"lib/shell-words.js",
			"lib/trim-run.mts",
			"lib/workflow-core-config.js",
			"release-issue-claim.js",
		]);
		expect(r.children).toEqual([]);
	});

	it("costs record-acts.js these modules and starts", () => {
		const r = guard("record-acts.js");
		expect(r.stdout).toBe("");
		expect(r.modules).toEqual([
			"lib/ansi-c.js",
			"lib/assignment-word.js",
			"lib/body-file.js",
			"lib/caught.js",
			"lib/child-buffer.mts",
			"lib/deref.js",
			"lib/entry-input.js",
			"lib/file-read.js",
			"lib/gh-acts.js",
			"lib/gh-issue-ref.js",
			"lib/gh-recorder-host.js",
			"lib/git-alias.js",
			"lib/git-options.js",
			"lib/git-read-memo.js",
			"lib/git.js",
			"lib/guard-cores.js",
			"lib/guard-entry.js",
			"lib/home-path.js",
			"lib/hook-deadline.js",
			"lib/host-root.js",
			"lib/if-clause.js",
			"lib/json-shape.mts",
			"lib/kit-context.js",
			"lib/main-checkout.js",
			"lib/outcome-error.js",
			"lib/read-fd.js",
			"lib/regex-group.mts",
			"lib/repo-path.js",
			"lib/review-suffix.js",
			"lib/shell-body-words.mts",
			"lib/shell-dirs.js",
			"lib/shell-lexer.js",
			"lib/shell-parse.js",
			"lib/shell-top-scopes.mts",
			"lib/shell-words.js",
			"lib/trim-run.mts",
			"lib/workflow-core-config.js",
			"record-acts.js",
		]);
		expect(r.children).toEqual([]);
	});

	it("costs start-lander-on-push.js these modules and starts", () => {
		const r = guard("start-lander-on-push.js");
		expect(r.stdout).toBe("");
		expect(r.modules).toEqual([
			"lib/ansi-c.js",
			"lib/assignment-word.js",
			"lib/caught.js",
			"lib/child-buffer.mts",
			"lib/deref.js",
			"lib/entry-input.js",
			"lib/git-alias.js",
			"lib/git-options.js",
			"lib/git-read-memo.js",
			"lib/git-tree.js",
			"lib/git.js",
			"lib/guard-cores.js",
			"lib/guard-entry.js",
			"lib/home-path.js",
			"lib/hook-deadline.js",
			"lib/host-root.js",
			"lib/if-clause.js",
			"lib/json-shape.mts",
			"lib/kit-context.js",
			"lib/lander-on-push.js",
			"lib/main-checkout.js",
			"lib/outcome-error.js",
			"lib/push-dests.js",
			"lib/read-fd.js",
			"lib/regex-group.mts",
			"lib/repo-path.js",
			"lib/review-suffix.js",
			"lib/shell-body-words.mts",
			"lib/shell-dirs.js",
			"lib/shell-lexer.js",
			"lib/shell-parse.js",
			"lib/shell-top-scopes.mts",
			"lib/shell-words.js",
			"lib/trim-run.mts",
			"lib/workflow-core-config.js",
			"start-lander-on-push.js",
		]);
		expect(r.children).toEqual([]);
	});
});
