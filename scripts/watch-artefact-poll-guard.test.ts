// @vitest-environment node

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const POLL_GUARD = join(__dirname, "guard-dispatch.js");

let root: string;
let artefact: string;

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "watch-artefact-poll-"));
	artefact = join(root, "artefact.md");
});

afterEach(() => {
	rmSync(root, { recursive: true, force: true });
});

describe("the poll guard (guard-dispatch.js's guard-agent-poll core)", () => {
	const pollGuard = (command: string) =>
		spawnSync(POLL_GUARD, [], {
			encoding: "utf8",
			input: JSON.stringify({
				hook_event_name: "PreToolUse",
				session_id: "s1",
				tool_name: "Bash",
				tool_input: { command },
			}),
			env: {
				...process.env,
				TMPDIR: join(root, "tmp"),
				CLAUDE_CONFIG_DIR: join(root, "claude-config"),
			},
		});
	const state = () => join(root, "tmp", "wfc-agent-poll", "s1");

	beforeEach(() => mkdirSync(join(root, "tmp")));

	it("never counts or refuses the watcher's invocation, however often it runs", () => {
		for (let i = 0; i < 5; i++) {
			const r = pollGuard(`node scripts/watch-artefact.js ${artefact} 120`);
			expect(r.status).toBe(0);
			expect(r.stdout).toBe("");
		}
		expect(existsSync(state())).toBe(false);
	});

	it("does count the hand-rolled timed check the watcher replaces", () => {
		expect(pollGuard(`sleep 120; wc -c ${artefact}`).status).toBe(0);
		expect(existsSync(state())).toBe(true);
	});
});
