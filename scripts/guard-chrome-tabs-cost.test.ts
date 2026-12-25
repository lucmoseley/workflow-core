// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { assertPin, spawnCallCost } from "./lib/call-cost-harness.js";
import {
	type CostFixture,
	defineCostFixture,
} from "./lib/hook-cost-testkit.ts";

const ENTRY = path.join(__dirname, "guard-chrome-tabs.mts");

const costFixture = defineCostFixture();

let fx: CostFixture;

beforeEach(() => {
	fx = costFixture("chrome-tabs-cost-");
});

afterEach(() => {
	fs.rmSync(fx.dir, { recursive: true, force: true });
});

const PIN = {
	deny: {
		"lib/chrome-child-store.js": "#8542",
		"lib/chrome-child.js": "#8542",
		"lib/chrome-session-tabs.mts": "#8542",
		"lib/chrome-windows.mts": "#8542",
		"lib/session-transcript.js": "#8542",
	},
	// measured 143804, plus 25%, #8542
	maxBytes: 180_000,
};

describe("guard-chrome-tabs.mts's per-call cost (#8542)", () => {
	it("keeps a Chrome tool call under PostToolUse within its load pin, and starts nothing", () => {
		const r = spawnCallCost(ENTRY, [], {
			cwd: fx.repo,
			env: { ...fx.env, CLAUDE_CODE_ENTRYPOINT: "cli" },
			stdin: JSON.stringify({
				session_id: "sess-8542",
				transcript_path: path.join(fx.dir, "home", "transcript.jsonl"),
				cwd: fx.repo,
				hook_event_name: "PostToolUse",
				tool_name: "mcp__claude-in-chrome__tabs_create_mcp",
				tool_input: {},
			}),
		});
		expect(r.stdout).toBe("");
		expect(r.modules).toContain("guard-chrome-tabs.mts");
		assertPin(r, PIN);
		expect(r.children).toEqual([]);
	});
});
