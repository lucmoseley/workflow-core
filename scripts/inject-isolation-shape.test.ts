// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isIsolated, SHAPE } from "./inject-isolation-shape.mts";
import { keptSpawn } from "./lib/kept-spawn.js";

const HOOK = path.join(__dirname, "inject-isolation-shape.mts");
const ROOT = "/home/u/repo";
const AGENT = "afe605581132bee16";
// guess, #7366: every isolated dispatch pays for the block, so it stays short
const CEILING_CHARS = 450;

let config: string;
beforeEach(() => {
	config = fs.mkdtempSync(path.join(os.tmpdir(), "isolation-shape-"));
});
afterEach(() => fs.rmSync(config, { recursive: true, force: true }));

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
			CLAUDE_CONFIG_DIR: config,
			CLAUDE_PROJECT_DIR: config,
		},
	});
	expect(r.stderr).toBe("");
	expect(r.status).toBe(0);
	return r.stdout;
};

describe("isIsolated", () => {
	it("holds for an agent whose cwd is its own harness worktree", () => {
		expect(isIsolated(buildPayload())).toBe(true);
	});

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
	])("fails for %s", (_name, extra) => {
		expect(isIsolated(buildPayload(extra))).toBe(false);
	});
});

describe("the shape block", () => {
	it("names all four rules", () => {
		expect(SHAPE).toMatch(/one plain command per Bash call/);
		expect(SHAPE).toMatch(/no `cd … &&` prefix/);
		expect(SHAPE).toMatch(/Edit or Write, never a heredoc/);
		expect(SHAPE).toMatch(/no loop or chain that names git/);
	});

	it(`stays at or under ${CEILING_CHARS} characters`, () => {
		expect(SHAPE.length).toBeLessThanOrEqual(CEILING_CHARS);
	});
});

describe("the hook process", () => {
	it("gives an isolated agent the block as SubagentStart additionalContext", () => {
		const out = JSON.parse(run(JSON.stringify(buildPayload())));
		expect(out).toEqual({
			hookSpecificOutput: {
				hookEventName: "SubagentStart",
				additionalContext: SHAPE,
			},
		});
	});

	it("prints nothing for a plain agent", () => {
		expect(run(JSON.stringify(buildPayload({ cwd: ROOT })))).toBe("");
	});

	it("prints nothing for a payload that does not parse", () => {
		expect(run("{not json")).toBe("");
	});
});
