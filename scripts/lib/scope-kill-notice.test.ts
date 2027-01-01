// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decide as failedCall } from "./failed-call-rules.js";
import { runCore } from "./guard-core-testkit.ts";
import { fakeKitContext } from "./kit-context-fake.ts";
import { buildMemoryEvents, writeSelfCgroup } from "./proc-fake.ts";
import { killNotice } from "./scope-kill-notice.mts";
import { buildHostPorts } from "./scope-kill-notice-host.mts";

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
	writeSelfCgroup(path.join(tmp, "proc"), `/user.slice/${unit}`);

const kills = (n: number, unit = UNIT) =>
	put(
		path.join(tmp, "cg", "user.slice", unit, "memory.events"),
		buildMemoryEvents(n),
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
		expect(said).toContain("queue-run.js --large <MiB>");
		expect(said).toContain("Never switch to a worse method");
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
			failedCall(
				"PostToolUseFailure",
				fakeKitContext({
					payload: { tool_name: "Bash", error: "Exit code 1", ...top },
					key: { agent: "main", sid: "s1" },
					...buildHostPorts({ log: vi.fn() }),
				}),
			);
		expect(failed({ is_interrupt: true })).toBeNull();
		const said = failed({ error: "Exit code 137\nKilled" })?.context;
		expect(said).toContain("killed 1 process(es)");
		expect(said).not.toContain("earlyoom");
		expect(call()).toBeNull();
	});

	it("keeps a mark that is still read from the sweep", () => {
		kills(3);
		call();
		const mark = path.join(tmp, "t", "wfc-scope-kills", "s1-main");
		const old = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000);
		fs.utimesSync(mark, old, old);
		expect(call()).toBeNull();
		expect(call()).toBeNull();
	});

	it("logs an unreadable count, and stays silent", () => {
		fs.mkdirSync(path.join(tmp, "cg", "user.slice", UNIT, "memory.events"), {
			recursive: true,
		});
		const log = vi.fn();
		expect(buildHostPorts({ log }).scopeKills()).toBeNull();
		expect(log).toHaveBeenCalledWith(expect.stringContaining("could not read"));
	});

	it("still says it, and logs, where the mark cannot be kept", () => {
		kills(1);
		put(path.join(tmp, "not-a-dir"), "");
		vi.stubEnv("TMPDIR", path.join(tmp, "not-a-dir"));
		const log = vi.fn();
		const ports = buildHostPorts({ log });
		expect(
			killNotice({ agent: "main", sid: "s1" }, { ...ports, log }),
		).toContain("killed 1 process(es)");
		expect(log).toHaveBeenCalledWith(expect.stringContaining("may repeat"));
	});

	it("logs a kill it cannot attribute to a session", () => {
		kills(1);
		const log = vi.fn();
		expect(killNotice(null, { ...buildHostPorts({ log }), log })).toBeNull();
		expect(log).toHaveBeenCalledWith(expect.stringContaining("no session_id"));
	});
});
