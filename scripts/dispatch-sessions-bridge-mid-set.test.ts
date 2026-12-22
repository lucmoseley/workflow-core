// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	dispatchFixture,
	ONE_SHORT_ATTEMPT,
} from "./lib/dispatch-sessions-testkit.ts";
import { shellQuote } from "./lib/sh-quote.mts";

const fx = dispatchFixture();
const { stubClaude, launchArgv, ledger, runCore } = fx;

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
});
