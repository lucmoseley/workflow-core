// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildAuthStatusBranch } from "./lib/auth-status-fake.ts";
import {
	agentsListing,
	dispatchFixture,
} from "./lib/dispatch-sessions-testkit.ts";
import { shellQuote } from "./lib/sh-quote.mts";
import { buildUsageBranch } from "./lib/usage-probe-fake.ts";

const fx = dispatchFixture();
const { stubClaude, stubPath, launchArgv, ledger, run, runCore } = fx;

const ONE_SHORT_ATTEMPT = {
	CLAUDE_INTEROP_PROBE_TIMEOUT: "1",
	CLAUDE_INTEROP_PROBE_ATTEMPTS: "1",
};

describe("the interop-bridge probe (mantahostels#3111)", () => {
	it("re-probes before each member, catching a bridge that wedges mid-set", async () => {
		stubClaude({});
		const at = path.join(fx.dir, "reg-wedges-later");
		const counter = path.join(fx.dir, "reg-calls");
		fs.writeFileSync(
			at,
			[
				"#!/bin/bash",
				`printf 'x' >> ${shellQuote(counter)}`,
				`n=$(wc -c < ${shellQuote(counter)})`,
				'if [ "$n" -le 1 ]; then exit 1; fi',
				"sleep 600",
			].join("\n"),
			{ mode: 0o755 },
		);
		const r = await runCore(["sonnet", "/implement 341"], {
			CLAUDE_INTEROP_REG: at,
			...ONE_SHORT_ATTEMPT,
		});
		expect(r.code).toBe(5);
		expect(r.stderr).toContain("interop bridge is wedged");
		expect(launchArgv()).toBeUndefined();
		expect(fs.existsSync(ledger())).toBe(false);
	});

	it("launches through a transient stall rather than calling it a wedge", async () => {
		stubClaude({});
		const at = path.join(fx.dir, "reg-stalls-once");
		const counter = path.join(fx.dir, "reg-stall-calls");
		fs.writeFileSync(
			at,
			[
				"#!/bin/bash",
				`printf 'x' >> ${shellQuote(counter)}`,
				`n=$(wc -c < ${shellQuote(counter)})`,
				'if [ "$n" -le 2 ]; then sleep 600; fi',
				"exit 1",
			].join("\n"),
			{ mode: 0o755 },
		);
		const r = await runCore(["sonnet", "/implement 341"], {
			CLAUDE_INTEROP_REG: at,
			CLAUDE_INTEROP_PROBE_TIMEOUT: "1",
		});
		expect(r.code).toBe(0);
		expect(r.stderr).not.toContain("interop bridge is wedged");
		expect(launchArgv()).toContain("--bg");
	});

	it("names the members already launched when the bridge wedges mid-set", async () => {
		stubClaude({});
		const at = path.join(fx.dir, "reg-wedges-after-one");
		const counter = path.join(fx.dir, "reg-calls-2");
		fs.writeFileSync(
			at,
			[
				"#!/bin/bash",
				`printf 'x' >> ${shellQuote(counter)}`,
				`n=$(wc -c < ${shellQuote(counter)})`,
				'if [ "$n" -le 2 ]; then exit 1; fi',
				"sleep 600",
			].join("\n"),
			{ mode: 0o755 },
		);
		const r = await runCore(
			["sonnet", "/implement 341", "opus", "/wayfinder 1114"],
			{
				CLAUDE_INTEROP_REG: at,
				...ONE_SHORT_ATTEMPT,
			},
		);
		expect(r.code).toBe(5);
		expect(r.stderr).toContain("1 member(s) HAD already launched");
		expect(r.stderr).toContain("/implement 341");
		expect(r.stderr).not.toContain("Nothing was recorded as dispatched");
		expect(fs.readFileSync(ledger(), "utf8")).toContain("/implement 341");
	});

	it("kills and reports a launch that hangs past the ceiling", () => {
		const at = stubPath();
		fs.writeFileSync(
			at,
			[
				"#!/bin/bash",
				buildAuthStatusBranch(),
				`printf '%s\\n' "$*" >> ${shellQuote(path.join(fx.dir, "argv"))}`,
				'for a in "$@"; do',
				'  if [ "$a" = "--bg" ]; then sleep 600; fi',
				"done",
				'log=""',
				'prev=""',
				'for a in "$@"; do',
				'  if [ "$prev" = "--debug-file" ]; then log="$a"; fi',
				'  prev="$a"',
				"done",
				'if [ -n "$log" ]; then',
				'  printf "[DEBUG] [AdvisorTool] Advisor model: opus\\n" > "$log"',
				buildUsageBranch({ session: 12, week: 3 }),
				"  exit 0",
				"fi",
				`if [ "$1" = "agents" ]; then printf '%s\\n' ${shellQuote(agentsListing())}; exit 0; fi`,
				"printf 'launched\\n'",
			].join("\n"),
			{ mode: 0o755 },
		);
		const r = run(["sonnet", "/implement 341"], {
			WFC_DISPATCH_LAUNCH_TIMEOUT: "1",
		});
		expect(r.code).toBe(5);
		expect(r.stderr).toContain("did not return within 1s");
		expect(fs.existsSync(ledger())).toBe(false);
	});
});
