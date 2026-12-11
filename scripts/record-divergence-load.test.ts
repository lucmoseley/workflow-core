// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { assertPin, callCost } from "./lib/call-cost-harness.js";

const RECORDER = path.resolve(__dirname, "record-divergence.js");

let scratch: string;

beforeEach(() => {
	scratch = fs.realpathSync(
		fs.mkdtempSync(path.join(os.tmpdir(), "divergence-load-")),
	);
});

afterEach(() => {
	fs.rmSync(scratch, { recursive: true, force: true });
});

const recorderCall = (output: string, command: string) => {
	const r = callCost(RECORDER, [], {
		stdin: JSON.stringify({
			tool_name: "Bash",
			tool_input: { command },
			tool_response: { stdout: output, stderr: "" },
			cwd: scratch,
		}),
		cwd: scratch,
		env: {
			PATH: process.env.PATH,
			HOME: scratch,
			CLAUDE_CONFIG_DIR: path.join(scratch, "config"),
			CLAUDE_PROJECT_DIR: scratch,
		},
	});
	expect(r.stdout).toBe("");
	return r;
};

describe("record-divergence.js's per-call cost (#2899)", () => {
	it("keeps a call that refused nothing within its load pin, and starts nothing", () => {
		const r = recorderCall("On branch main\nnothing to commit", "git status");
		assertPin(r, {
			deny: {
				"lib/arbiter-core.js": "#2797",
				"lib/check.js": "#3457",
				"lib/claude-sessions.js": "#2797",
				"lib/git-tree.js": "#2883",
				"lib/git.js": "#2797",
				"lib/host-root.js": "#4271",
				"lib/landing-refs.js": "#2797",
				"lib/ps-bin.mts": "#7397",
				"lib/shell-parse.js": "#2797",
				"lib/trim-run.mts": "#6148",
				"lib/write-fd.js": "#3663",
			},
			// measured 17878, #7718
			maxBytes: 22_400,
		});
		expect(r.children).toEqual([]);
	});

	it("loads the command walk once a refusal reaches it", () => {
		expect(
			recorderCall("fatal: Not possible to fast-forward, aborting.", "git pull")
				.modules,
		).toContain("lib/shell-parse.js");
	});
});
