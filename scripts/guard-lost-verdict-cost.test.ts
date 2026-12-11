// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { callCost } from "./lib/call-cost-harness.js";
import {
	type CostFixture,
	defineCostFixture,
} from "./lib/hook-cost-testkit.ts";

const ENTRY = path.join(__dirname, "guard-lost-verdict.js");

const costFixture = defineCostFixture();

let fx: CostFixture;

beforeEach(() => {
	fx = costFixture("lost-verdict-cost-");
});

afterEach(() => {
	fs.rmSync(fx.dir, { recursive: true, force: true });
});

const guard = (payload: Record<string, unknown>) =>
	callCost(ENTRY, [], {
		cwd: fx.repo,
		env: fx.env,
		stdin: JSON.stringify({
			session_id: "sess-5338",
			transcript_path: path.join(fx.dir, "home", "transcript.jsonl"),
			cwd: fx.repo,
			tool_name: "Bash",
			tool_input: { command: "ls" },
			duration_ms: 12,
			...payload,
		}),
	});

describe("guard-lost-verdict.js's per-call cost (#5338)", () => {
	it("costs a plain Bash call under PostToolUse these modules and starts", () => {
		const r = guard({
			hook_event_name: "PostToolUse",
			tool_response: { stdout: "README.md\n", stderr: "" },
		});
		expect(r.stdout).toBe("");
		// #1497
		expect(r.modules).toEqual([
			"guard-lost-verdict.js",
			"lib/ansi-c.js",
			"lib/assignment-word.js",
			"lib/caught.js",
			"lib/child-buffer.mts",
			"lib/child-failure.js",
			"lib/deref.js",
			"lib/entry-input.js",
			"lib/file-read.js",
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
			"lib/is-under.mts",
			"lib/json-shape.mts",
			"lib/kit-context.js",
			"lib/list-entry.mts",
			"lib/lost-verdict-host.js",
			"lib/lost-verdict.js",
			"lib/main-checkout.js",
			"lib/noop.js",
			"lib/npm-options.js",
			"lib/outcome-error.js",
			"lib/read-fd.js",
			"lib/regex-group.mts",
			"lib/repo-path.js",
			"lib/review-suffix.js",
			"lib/script-parse-memo.mts",
			"lib/sh-quote.mts",
			"lib/shell-body-words.mts",
			"lib/shell-braced.mts",
			"lib/shell-dirs.js",
			"lib/shell-lexer.js",
			"lib/shell-parse.js",
			"lib/shell-top-scopes.mts",
			"lib/shell-words.js",
			"lib/suite-launch.js",
			"lib/test-kind.mts",
			"lib/trim-run.mts",
			"lib/workflow-core-config.js",
		]);
		expect(r.children).toEqual([]);
	});

	it("costs a plain failed Bash call under PostToolUseFailure these modules and starts", () => {
		const r = guard({
			hook_event_name: "PostToolUseFailure",
			error:
				"Exit code 2\nls: cannot access 'missing': No such file or directory",
			is_interrupt: false,
		});
		expect(r.stdout).toBe("");
		// #1497
		expect(r.modules).toEqual([
			"guard-lost-verdict.js",
			"lib/ansi-c.js",
			"lib/assignment-word.js",
			"lib/caught.js",
			"lib/child-buffer.mts",
			"lib/child-failure.js",
			"lib/deref.js",
			"lib/entry-input.js",
			"lib/file-read.js",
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
			"lib/is-under.mts",
			"lib/json-shape.mts",
			"lib/kit-context.js",
			"lib/list-entry.mts",
			"lib/lost-verdict-host.js",
			"lib/lost-verdict.js",
			"lib/main-checkout.js",
			"lib/noop.js",
			"lib/npm-options.js",
			"lib/outcome-error.js",
			"lib/read-fd.js",
			"lib/regex-group.mts",
			"lib/repo-path.js",
			"lib/review-suffix.js",
			"lib/script-parse-memo.mts",
			"lib/sh-quote.mts",
			"lib/shell-body-words.mts",
			"lib/shell-braced.mts",
			"lib/shell-dirs.js",
			"lib/shell-lexer.js",
			"lib/shell-parse.js",
			"lib/shell-top-scopes.mts",
			"lib/shell-words.js",
			"lib/suite-launch.js",
			"lib/test-kind.mts",
			"lib/trim-run.mts",
			"lib/workflow-core-config.js",
		]);
		expect(r.children).toEqual([]);
	});
});
