// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { assertPin, callCost } from "./lib/call-cost-harness.js";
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

const PIN = {
	deny: {
		"lib/arbiter-core.js": "#2899",
		"lib/deny-capable.js": "#3272",
		"lib/gh-binary.js": "#5564",
		"lib/git-file.js": "#5933",
		"lib/git-objects.js": "#3139",
		"lib/git-tree.js": "#3137",
		"lib/guard-render.js": "#6015",
		"lib/hook-envelope.js": "#2786",
		"lib/hook-events.js": "#3438",
		"lib/launch-route.js": "#5800",
		"lib/marker-root.js": "#2784",
		"lib/refuse-on-throw.js": "#3137",
		"lib/rule-text.js": "#3137",
		"lib/script-path.js": "#2799",
		"lib/suite-ceiling.js": "#2696",
		"lib/test-log.js": "#2799",
		"lib/test-pass-marker.js": "#2799",
		"lib/write-fd.js": "#4127",
	},
	// measured 722872, #7718
	maxBytes: 904_000,
};

describe("guard-lost-verdict.js's per-call cost (#5338)", () => {
	it("keeps a plain Bash call under PostToolUse within its load pin, and starts nothing", () => {
		const r = guard({
			hook_event_name: "PostToolUse",
			tool_response: { stdout: "README.md\n", stderr: "" },
		});
		expect(r.stdout).toBe("");
		// #1497
		assertPin(r, PIN);
		expect(r.children).toEqual([]);
	});

	it("keeps a plain failed Bash call under PostToolUseFailure within its load pin, and starts nothing", () => {
		const r = guard({
			hook_event_name: "PostToolUseFailure",
			error:
				"Exit code 2\nls: cannot access 'missing': No such file or directory",
			is_interrupt: false,
		});
		expect(r.stdout).toBe("");
		// #1497
		assertPin(r, PIN);
		expect(r.children).toEqual([]);
	});
});
