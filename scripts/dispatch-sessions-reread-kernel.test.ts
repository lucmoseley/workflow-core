// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { dispatchFixture } from "./lib/dispatch-sessions-testkit.ts";
import { shellQuote } from "./lib/sh-quote.mts";

const fx = dispatchFixture();
const { stubClaude, launchArgv, readArgvLines, runCore, readLaunches } = fx;

describe("the kernel-stall check (#867)", () => {
	function kernelStalled(): string {
		const at = path.join(fx.dir, "kernel-stalled.log");
		fs.writeFileSync(
			at,
			"2026-10-07T22:43:24+08:00 host kernel: rcu: INFO: rcu_preempt detected stalls on CPUs/tasks:\n",
		);
		return at;
	}

	it("refuses the whole call on a stalled boot, naming the first stall's time", async () => {
		stubClaude({});
		const r = await runCore(
			["sonnet", "/implement 341", "opus", "/wayfinder 1114"],
			{
				WFC_KERNEL_LOG: kernelStalled(),
			},
		);
		expect(r.code).toBe(5);
		expect(r.stderr).toContain("RCU stall");
		expect(r.stderr).toContain("2026-10-07T22:43:24+08:00");
		expect(r.stderr).toContain("wsl --shutdown");
		expect(readArgvLines()).toEqual([]);
	});

	it("launches normally on a clean boot", async () => {
		stubClaude({});
		const r = await runCore(["sonnet", "/implement 341"]);
		expect(r.code).toBe(0);
		expect(launchArgv()).toBeDefined();
	});

	it("launches where the kernel log cannot be read", async () => {
		stubClaude({});
		const r = await runCore(["sonnet", "/implement 341"], {
			WFC_KERNEL_LOG: path.join(fx.dir, "no-such-log"),
		});
		expect(r.code).toBe(0);
		expect(launchArgv()).toBeDefined();
	});

	it("re-checks before each member, naming the ones already launched and --force", async () => {
		stubClaude({});
		const calls = path.join(fx.dir, "journal-calls");
		const journal = path.join(fx.dir, "journalctl-stalls-later");
		fs.writeFileSync(
			journal,
			[
				"#!/bin/bash",
				`printf 'x' >> ${shellQuote(calls)}`,
				`n=$(wc -c < ${shellQuote(calls)})`,
				'if [ "$n" -le 2 ]; then echo "2026-10-07T22:40:00+08:00 host kernel: ok"; exit 0; fi',
				'echo "2026-10-07T22:43:24+08:00 host kernel: rcu: INFO: rcu_preempt detected stalls on CPUs/tasks:"',
			].join("\n"),
			{ mode: 0o755 },
		);
		const r = await runCore(
			["sonnet", "/implement 341", "opus", "/wayfinder 1114"],
			{
				WFC_KERNEL_LOG: "",
				WFC_JOURNALCTL: journal,
				WFC_DMESG: path.join(fx.dir, "no-such-dmesg"),
			},
		);
		expect(r.code).toBe(5);
		expect(r.stderr).toContain("1 member(s) HAD already launched");
		expect(r.stderr).toContain("/implement 341");
		expect(r.stderr).toContain("re-run with --force");
		expect(readLaunches()).toHaveLength(1);
	});
});

describe("the scheduler-clock check (#2779)", () => {
	it("refuses the whole call on a frozen clock, naming the signal", async () => {
		stubClaude({});
		const r = await runCore(
			["sonnet", "/implement 341", "opus", "/wayfinder 1114"],
			{
				WFC_SCHED_CLOCK: fx.schedClock(0),
			},
		);
		expect(r.code).toBe(5);
		expect(r.stderr).toContain("SCHED-CLOCK-FROZEN");
		expect(r.stderr).not.toContain("RCU stall");
		expect(r.stderr).toContain("wsl --shutdown");
		expect(readArgvLines()).toEqual([]);
	});

	it("launches on a clock it cannot read (#4092)", async () => {
		stubClaude({});
		const r = await runCore(["sonnet", "/implement 341"], {
			WFC_SCHED_CLOCK: path.join(fx.dir, "no-clock"),
		});
		expect(r.code).toBe(0);
		expect(launchArgv()).toBeDefined();
	});

	it("launches once the clock moves again", async () => {
		stubClaude({});
		const r = await runCore(["sonnet", "/implement 341"], {
			WFC_SCHED_CLOCK: fx.schedClock(1),
		});
		expect(r.code).toBe(0);
		expect(launchArgv()).toBeDefined();
	});
});
