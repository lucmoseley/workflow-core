// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readGuardErrorsLog } from "./lib/guard-errors-log-testkit.ts";
import { keptSpawn } from "./lib/kept-spawn.js";
import { agentStem } from "./lib/scratch-stem.mts";

const HOOK = path.join(__dirname, "inject-agent-start.mts");
const ROOT = "/home/u/repo";
const SID = "568e23a0-f744-4e07-b0dd-729648be5596";
const AGENT = "afe605581132bee16";
// guess, #7366: every isolated dispatch pays for the block, so it stays short
const CEILING_CHARS = 450;
// guess, #8236
const STEM_CEILING_CHARS = 300;
// guess, #8528
const REPORT_CEILING_CHARS = 400;
const REPORT_LINE =
	/^Your final report says, .* were not run; .* from inference, .* only searched, sampled or saw cut short/;

let tmpDir: string;
beforeEach(() => {
	tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "inject-agent-start-"));
});
afterEach(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

const buildPayload = (extra: object = {}) => ({
	hook_event_name: "SubagentStart",
	session_id: SID,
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
	it("gets the report line, its stem and the shape block as SubagentStart additionalContext", () => {
		const out = JSON.parse(run(JSON.stringify(buildPayload())));
		expect(out.hookSpecificOutput.hookEventName).toBe("SubagentStart");
		const told: string = out.hookSpecificOutput.additionalContext;
		const blocks = told.split("\n\n");
		expect(blocks).toHaveLength(3);
		const [report, stem, shape] = blocks;
		expect(report).toMatch(REPORT_LINE);
		expect(stem).toContain(`\`${agentStem(SID, AGENT)}\``);
		expect(shape).toMatch(/one plain command per Bash call/);
		expect(told).toMatch(/no `cd … &&` prefix/);
		expect(told).toMatch(/Edit or Write, never a heredoc/);
		expect(told).toMatch(/no loop or chain that names git/);
		expect(String(shape).length).toBeLessThanOrEqual(CEILING_CHARS);
	});
});

const contextOf = (extra: object): string =>
	JSON.parse(run(JSON.stringify(buildPayload(extra)))).hookSpecificOutput
		.additionalContext;

describe("an agent with a shell (#8236)", () => {
	it("gets the report line, its own scratch stem, the same for its id every time, and no isolation shape outside a worktree", () => {
		const told = contextOf({ cwd: ROOT });
		const stem = String(agentStem(SID, AGENT));
		const blocks = told.split("\n\n");
		expect(blocks).toHaveLength(2);
		const [report, stemBlock] = blocks;
		expect(report).toMatch(REPORT_LINE);
		expect(stemBlock?.startsWith(`Scratch stem: \`${stem}\`.`)).toBe(true);
		expect(told).toContain(`\`notes-${stem}.md\``);
		expect(told).not.toMatch(/one plain command per Bash call/);
		expect(stemBlock?.length).toBeLessThanOrEqual(STEM_CEILING_CHARS);
		expect(contextOf({ cwd: ROOT })).toBe(told);
	});

	it("gets a stem its sibling agent does not", () => {
		expect(contextOf({ cwd: ROOT })).not.toBe(
			contextOf({ cwd: ROOT, agent_id: "a797fcbaf0dd2c45f" }),
		);
	});
});

describe("any other agent", () => {
	it.each([
		["a web-fetch agent", { cwd: ROOT, agent_type: "web-fetch" }],
		["a statusline-setup agent", { cwd: ROOT, agent_type: "statusline-setup" }],
		["no agent id", { agent_id: undefined }],
		["an empty agent id", { agent_id: "" }],
	])("gets only the report line as %s", (_name, extra) => {
		const told = contextOf(extra);
		expect(told).toMatch(REPORT_LINE);
		expect(told).not.toContain("\n\n");
		expect(told.length).toBeLessThanOrEqual(REPORT_CEILING_CHARS);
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
		["no cwd", { cwd: undefined }],
	])("gets no isolation shape at %s", (_name, extra) => {
		expect(contextOf(extra)).not.toMatch(/one plain command per Bash call/);
	});

	it.each([
		["does not parse", "{not json"],
		["is not a JSON object", "[]"],
	])("gets nothing from a payload that %s", (_name, stdin) => {
		expect(run(stdin)).toBe("");
		expect(readGuardErrorsLog(tmpDir)).toContain(
			"inject-agent-start payload unreadable",
		);
	});
});
