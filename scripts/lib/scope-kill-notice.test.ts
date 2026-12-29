// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decide as failedCall } from "./failed-call-rules.js";
import { runCore } from "./guard-core-testkit.ts";
import { buildHostPorts } from "./scope-kill-notice-host.js";

const UNIT = "wfc-session-123-456.scope";
let tmp: string;

beforeEach(() => {
	tmp = fs.mkdtempSync(path.join(os.tmpdir(), "scope-kill-"));
	vi.stubEnv("TMPDIR", path.join(tmp, "t"));
	vi.stubEnv("WFC_PROC", path.join(tmp, "proc"));
	vi.stubEnv("WFC_CGROUP_ROOT", path.join(tmp, "cg"));
	inCgroup(UNIT);
});

afterEach(() => {
	vi.unstubAllEnvs();
	fs.rmSync(tmp, { recursive: true, force: true });
});

function put(file: string, text: string) {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, text);
}

const inCgroup = (unit: string) =>
	put(path.join(tmp, "proc", "self", "cgroup"), `0::/user.slice/${unit}\n`);

const kills = (n: number, unit = UNIT) =>
	put(
		path.join(tmp, "cg", "user.slice", unit, "memory.events"),
		`low 0\nmax 9\noom ${n}\noom_kill ${n}\n`,
	);

const call = (top: Record<string, unknown> = {}) => {
	const { output } = runCore(
		"tell-scope-kills",
		{
			hook_event_name: "PostToolUse",
			tool_name: "Bash",
			session_id: "s1",
			tool_input: { command: "true" },
			...top,
		},
		{ root: tmp, event: "PostToolUse" },
	);
	return output?.additionalContext ?? null;
};

describe("tell-scope-kills (#8664)", () => {
	it("says each rise once, naming the new kills and how to list them", () => {
		kills(0);
		expect(call()).toBeNull();
		kills(3);
		const said = call();
		expect(said).toContain("killed 3 process(es)");
		expect(said).toContain("3.5 GiB");
		expect(said).toContain(`journalctl -k | grep 'oom_memcg=.*/${UNIT},'`);
		expect(call()).toBeNull();
		kills(5);
		expect(call()).toContain("killed 2 process(es)");
	});

	it("tells the parent although a subagent's call saw the rise first", () => {
		kills(2);
		expect(call({ agent_id: "a1" })).toContain("killed 2 process(es)");
		expect(call({ agent_id: "a1" })).toBeNull();
		expect(call()).toContain("killed 2 process(es)");
		kills(3);
		expect(call({ agent_id: "a2" })).toContain("killed 1 process(es)");
	});

	it("counts afresh in a new scope of the same session", () => {
		kills(4);
		call();
		const next = "wfc-session-789-1011.scope";
		inCgroup(next);
		kills(1, next);
		expect(call()).toContain("killed 1 process(es)");
	});

	it("says nothing outside a session scope or with the count unreadable", () => {
		expect(call()).toBeNull();
		kills(3);
		inCgroup("run-u1.scope");
		expect(call()).toBeNull();
		fs.rmSync(path.join(tmp, "proc"), { recursive: true });
		expect(call()).toBeNull();
	});

	it("reports a kill on the failed Bash call that took it", () => {
		kills(1);
		const failed = (top: Record<string, unknown>) =>
			failedCall("PostToolUseFailure", {
				payload: { tool_name: "Bash", error: "Exit code 1", ...top },
				key: { agent: "main", sid: "s1" },
				log: vi.fn(),
				...buildHostPorts({ log: vi.fn() }),
			} as never);
		expect(failed({ is_interrupt: true })).toBeNull();
		expect(failed({})?.context).toContain("killed 1 process(es)");
		expect(call()).toBeNull();
	});
});
