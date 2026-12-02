// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { failOpenLogPath, readFailOpenLog } from "./guard-log-fixture.ts";
import {
	dispatchCoreOutput,
	guardDirs,
	runDispatchCore,
} from "./lib/pretool-guard-testkit.ts";
import { CONTRACT } from "./lib/workflow-core-config.js";

const CORE = "guard-agent-poll";

let dir: string;
let config: string;
let project: string;
let tmp: string;

const buildBashCall = (command: string, session = "s1") => ({
	session_id: session,
	tool_name: "Bash",
	tool_input: { command },
});

const emission = (
	payload: Record<string, unknown>,
	env: NodeJS.ProcessEnv = {},
): Record<string, string> | null =>
	dispatchCoreOutput(CORE, payload, {
		project,
		config,
		cwd: project,
		env: { TMPDIR: tmp, ...env },
	});

beforeEach(() => {
	({ dir, config } = guardDirs("guard-agent-poll-"));
	project = path.join(dir, "project");
	tmp = path.join(dir, "tmp");
	fs.mkdirSync(project);
	fs.mkdirSync(tmp);
});

afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("the guard, end to end", () => {
	it("refuses the second no-op as JSON on exit 0, its window under the env's TMPDIR", () => {
		expect(emission(buildBashCall("true"))).toBeNull();
		const out = emission(buildBashCall("true"));
		expect(out?.permissionDecision).toBe("deny");
		expect(out?.permissionDecisionReason).toMatch(
			/^Ending a turn is not a tool call\./,
		);
		expect(
			fs.readFileSync(path.join(tmp, "wfc-agent-poll", "s1"), "utf8"),
		).toMatch(/^\d+\tnoop\n$/);
		expect(fs.existsSync(failOpenLogPath(config, project))).toBe(false);
	});

	it("warns a fourth timed check as context, its watcher spelled at the plugin root in an install", () => {
		const install = path.join(dir, "install");
		fs.mkdirSync(path.join(install, "scripts"), { recursive: true });
		fs.writeFileSync(path.join(install, "scripts", "watch-artefact.js"), "");
		const env = { WFC_SCRIPT_ROOT: install };
		for (let i = 0; i < 3; i++)
			expect(emission(buildBashCall("sleep 1; ls"), env)).toBeNull();
		const out = emission(buildBashCall("sleep 1; ls"), env);
		expect(out?.permissionDecision).toBeUndefined();
		expect(out?.additionalContext).toContain(
			`node ${install}/scripts/watch-artefact.js <artefact> 120 --log <output_file>`,
		);
	});

	it("keys a subagent's window by the payload's agent_id, and tells it to wait in the turn (#1169)", () => {
		const sub = { ...buildBashCall("true"), agent_id: "x/y" };
		expect(emission(sub)).toBeNull();
		const out = emission(sub);
		expect(out?.permissionDecisionReason).toContain("You are a subagent");
		expect(fs.readdirSync(path.join(tmp, "wfc-agent-poll"))).toEqual([
			"s1.ax_y",
		]);
	});
});

describe("a host listing the guard under `disabled`", () => {
	const declare = (disabled: string[]) => {
		fs.mkdirSync(path.join(project, ".claude"));
		fs.writeFileSync(
			path.join(project, ".claude", "workflow-core.json"),
			JSON.stringify({ contract: CONTRACT, disabled }),
		);
	};

	it("is silenced by the dispatcher row's name, so one entry stands down every route (#569)", () => {
		declare(["guard-agent-poll"]);
		expect(emission(buildBashCall("true"))).toBeNull();
		expect(emission(buildBashCall("true"))).toBeNull();
	});

	it("still refuses where the list names another hook", () => {
		declare(["guard-branch"]);
		expect(emission(buildBashCall("true"))).toBeNull();
		expect(emission(buildBashCall("true"))?.permissionDecision).toBe("deny");
	});
});

describe("the fail-open record", () => {
	it("records a payload carrying no session_id under the core's name, allowing", () => {
		const r = runDispatchCore(
			CORE,
			{ tool_name: "Bash", tool_input: { command: "true" } },
			{ project, config, cwd: project, env: { TMPDIR: tmp } },
		);
		expect([r.status, r.stdout, r.stderr]).toEqual([0, "", ""]);
		const lines = readFailOpenLog(config, project).trim().split("\n");
		expect(lines).toHaveLength(1);
		expect(lines[0]?.split("\t")).toEqual([
			expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
			CORE,
			expect.stringMatching(
				/no session_id in payload — poll check allowed unchecked/,
			),
		]);
	});
});
