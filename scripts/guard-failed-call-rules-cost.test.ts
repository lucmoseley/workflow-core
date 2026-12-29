// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { assertPin, callCost } from "./lib/call-cost-harness.js";
import {
	type CostFixture,
	defineCostFixture,
} from "./lib/hook-cost-testkit.ts";

const ENTRY = path.join(__dirname, "guard-failed-call-rules.js");

const costFixture = defineCostFixture();

let fx: CostFixture;

beforeEach(() => {
	fx = costFixture("failed-call-rules-cost-");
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
			...payload,
		}),
	});

const PIN = {
	deny: {
		"lib/arbiter-core.js": "#2899",
		"lib/atomic-write.js": "#8664",
		"lib/deny-capable.js": "#3272",
		"lib/dir-lock.js": "#8664",
		"lib/gh-binary.js": "#5564",
		"lib/git-file.js": "#5933",
		"lib/git-objects.js": "#3139",
		"lib/git-options.js": "#5933",
		"lib/git-tree.js": "#3137",
		"lib/guard-render.js": "#6015",
		"lib/hook-envelope.js": "#2786",
		"lib/hook-events.js": "#3438",
		"lib/if-clause.js": "#3224",
		"lib/marker-root.js": "#2784",
		"lib/refuse-on-throw.js": "#3137",
		"lib/rule-text.js": "#3137",
		"lib/script-path.js": "#2799",
		"lib/session-scope.js": "#8664",
		"lib/shell-parse.js": "#3137",
		"lib/trim-run.mts": "#6148",
		"lib/write-fd.js": "#4127",
	},
	// measured 103760, #7718
	maxBytes: 130_000,
};

describe("guard-failed-call-rules.js's per-call cost (#5338)", () => {
	it("keeps an ordinary failed Bash call under PostToolUseFailure within its load pin, and starts nothing", () => {
		const r = guard({
			hook_event_name: "PostToolUseFailure",
			tool_name: "Bash",
			tool_input: { command: "ls missing" },
			error:
				"Exit code 2\nls: cannot access 'missing': No such file or directory",
			is_interrupt: false,
		});
		expect(r.stdout).toBe("");
		// #1497
		assertPin(r, PIN);
		expect(r.children).toEqual([]);
	});

	it("keeps an ordinary PostToolBatch within its load pin, and starts nothing", () => {
		const r = guard({
			hook_event_name: "PostToolBatch",
			tool_calls: [
				{
					tool_name: "Bash",
					tool_input: { command: "ls" },
					tool_use_id: "a",
					tool_response: { stdout: "README.md\n", stderr: "" },
				},
				{
					tool_name: "Read",
					tool_input: { file_path: path.join(fx.repo, "README.md") },
					tool_use_id: "b",
					tool_response: "fixture\n",
				},
			],
		});
		expect(r.stdout).toBe("");
		// #1497
		assertPin(r, PIN);
		expect(r.children).toEqual([]);
	});
});
