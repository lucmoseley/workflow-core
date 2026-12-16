// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { assertPin, callCostAsync } from "./lib/call-cost-harness.js";

const SCRIPT = path.resolve(__dirname, "refill-loop.js");

let dir: string;

beforeEach(() => {
	dir = fs.realpathSync(
		fs.mkdtempSync(path.join(os.tmpdir(), "refill-status-load-")),
	);
});

afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});

describe("refill-loop.js status's per-call cost (#4821)", () => {
	it("loads neither the tick, the morning review nor the session store to show status", async () => {
		const r = await callCostAsync(SCRIPT, ["status", "--json"], {
			cwd: dir,
			env: {
				PATH: process.env.PATH,
				WFC_REFILL_DIR: dir,
				CLAUDE_PROJECT_DIR: dir,
				HOME: dir,
				CLAUDE_CONFIG_DIR: path.join(dir, ".claude3"),
				WFC_CLAUDE_BIN: path.join(dir, "no-claude"),
			},
		});
		expect(JSON.parse(r.stdout).running).toBe(false);
		expect(r.modules).toContain("lib/refill-io.js");
		assertPin(r, {
			deny: {
				"lib/baseline-cache.mts": "#6226",
				"lib/claude-stop.js": "#2848",
				"lib/code-edges.js": "#5178",
				"lib/fault-diff.js": "#1801",
				"lib/fault-profiles.js": "#2975",
				"lib/git-options.js": "#5933",
				"lib/hung-jobs.js": "#3498",
				"lib/launch-route.js": "#5800",
				"lib/log-trim.mts": "#7617",
				"lib/morning-review.js": "#4821",
				"lib/notify-report.js": "#1974",
				"lib/part-suite-peak.js": "#5366",
				"lib/project-dirs.js": "#4821",
				"lib/reaped-jobs.js": "#5331",
				"lib/refill-breaker.js": "#7133",
				"lib/refill-outside.js": "#4816",
				"lib/refill-synthetic.js": "#5324",
				"lib/refill-tick.js": "#4821",
				"lib/registry-agents.js": "#6541",
				"lib/retro-bundles.js": "#2003",
				"lib/rule-text.js": "#4155",
				"lib/run-memory.js": "#5175",
				"lib/shell-parse.js": "#6790",
				"lib/shell-words.js": "#7420",
				"lib/shortlist-parse.js": "#6235",
				"lib/suite-handoff.js": "#2931",
				"lib/test-file-timings.js": "#2770",
				"lib/tree-drift.js": "#1464",
				"lib/tree-listing.mts": "#6237",
				"lib/vitest-runner.mts": "#6140",
			},
			// measured 1328584, #7718
			maxBytes: 1_661_000,
		});
		expect(r.children).toEqual([]);
	});
});
