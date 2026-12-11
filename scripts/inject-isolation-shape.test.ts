// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readGuardErrorsLog } from "./lib/guard-errors-log-testkit.ts";
import { keptSpawn } from "./lib/kept-spawn.js";

const HOOK = path.join(__dirname, "inject-isolation-shape.mts");
const ROOT = "/home/u/repo";
const AGENT = "afe605581132bee16";
// guess, #7366: every isolated dispatch pays for the block, so it stays short
const CEILING_CHARS = 450;

let tmpDir: string;
beforeEach(() => {
	tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "isolation-shape-"));
});
afterEach(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

const buildPayload = (extra: object = {}) => ({
	hook_event_name: "SubagentStart",
	session_id: "568e23a0-f744-4e07-b0dd-729648be5596",
	agent_type: "general-purpose",
	agent_id: AGENT,
	cwd: `${ROOT}/.claude/worktrees/agent-${AGENT}`,
	...extra,
});

const run = (stdin: string) => {
	const r = keptSpawn("boundary").spawnSync(process.execPath, [HOOK], {
		input: stdin,
		encoding: "utf8",
		env: {
			...process.env,
			CLAUDE_CONFIG_DIR: tmpDir,
			CLAUDE_PROJECT_DIR: tmpDir,
		},
	});
	expect(r.stderr).toBe("");
	expect(r.status).toBe(0);
	return r.stdout;
};

describe("an agent in its own harness worktree", () => {
	it("gets the shape block as SubagentStart additionalContext", () => {
		const out = JSON.parse(run(JSON.stringify(buildPayload())));
		expect(out.hookSpecificOutput.hookEventName).toBe("SubagentStart");
		const told: string = out.hookSpecificOutput.additionalContext;
		expect(told).toMatch(/one plain command per Bash call/);
		expect(told).toMatch(/no `cd … &&` prefix/);
		expect(told).toMatch(/Edit or Write, never a heredoc/);
		expect(told).toMatch(/no loop or chain that names git/);
		expect(told.length).toBeLessThanOrEqual(CEILING_CHARS);
	});
});

describe("any other agent", () => {
	it.each([
		["the project root", { cwd: ROOT }],
		[
			"a session worktree the parent works in",
			{ cwd: `${ROOT}/.claude/worktrees/implement-7366` },
		],
		[
			"another agent's worktree",
			{ cwd: `${ROOT}/.claude/worktrees/agent-a797fcbaf0dd2c45f` },
		],
		[
			"a worktrees folder outside .claude",
			{ cwd: `${ROOT}/worktrees/agent-${AGENT}` },
		],
		["no agent id", { agent_id: undefined }],
		["an empty agent id", { agent_id: "" }],
		["no cwd", { cwd: undefined }],
	])("gets nothing at %s", (_name, extra) => {
		expect(run(JSON.stringify(buildPayload(extra)))).toBe("");
	});

	it.each([
		["does not parse", "{not json"],
		["is not a JSON object", "[]"],
	])(
		"gets nothing from a payload that %s, and the guard-error log says so",
		(_name, stdin) => {
			expect(run(stdin)).toBe("");
			expect(readGuardErrorsLog(tmpDir)).toContain(
				"inject-isolation-shape payload unreadable",
			);
		},
	);
});
