// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { assertPin, callCost } from "./lib/call-cost-harness.js";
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
	it("keeps start-lander-on-push.js within its load pin, and starts nothing", () => {
		const r = guard("start-lander-on-push.js");
		expect(r.stdout).toBe("");
		assertPin(r, {
			deny: {
				"lib/arbiter-core.js": "#2899",
				"lib/deny-capable.js": "#3272",
				"lib/gh-binary.js": "#5564",
				"lib/git-file.js": "#5933",
				"lib/git-objects.js": "#3139",
				"lib/guard-render.js": "#6015",
				"lib/hook-envelope.js": "#2786",
				"lib/hook-events.js": "#3438",
				"lib/landing-refs.js": "#4485",
				"lib/marker-root.js": "#2784",
				"lib/npm-options.js": "#6628",
				"lib/refuse-on-throw.js": "#3137",
				"lib/rule-text.js": "#3137",
				"lib/script-path.js": "#2799",
				"lib/write-fd.js": "#4127",
			},
			// measured 692834, #7718
			maxBytes: 867_000,
		});
		expect(r.children).toEqual([]);
	});
});
