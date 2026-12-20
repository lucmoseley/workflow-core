// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	agentsListing,
	dispatchFixture,
} from "./lib/dispatch-sessions-testkit.ts";

const fx = dispatchFixture();
const { stubClaude, launchArgv, readArgvLines, runCore, readLaunches } = fx;

describe("the per-member admission re-read (mantahostels#2553)", () => {
	it("launches a member when the re-read shows headroom", async () => {
		stubClaude({});
		const r = await runCore(["sonnet", "/implement 341"]);
		expect(r.code).toBe(0);
		expect(launchArgv()).toContain("--bg");
	});

	it("refuses a member when the re-read shows no headroom, and names it", async () => {
		stubClaude({
			agentsJson: agentsListing(true),
		});
		fs.writeFileSync(fx.meminfo, "MemAvailable:    10 kB\n");
		const r = await runCore(["sonnet", "/implement 341"]);
		expect(r.code).toBe(0);
		expect(r.stderr).toContain("REFUSED: /implement 341");
		expect(r.stderr).toContain("not launching this member");
		expect(r.stderr).toContain("--force-memory overrides a memory one");
		expect(readArgvLines().some((l) => l.includes("--bg"))).toBe(false);
	});

	it("refuses every low-headroom member in a set, not only the first, naming each and launching none", async () => {
		stubClaude({
			agentsJson: agentsListing(true),
		});
		fs.writeFileSync(fx.meminfo, "MemAvailable:    10 kB\n");
		const r = await runCore([
			"sonnet",
			"/implement 341",
			"opus",
			"/wayfinder 1114",
		]);
		expect(r.code).toBe(0);
		expect(r.stderr).toContain("REFUSED: /implement 341");
		expect(r.stderr).toContain("REFUSED: /wayfinder 1114");
		expect(readArgvLines().some((l) => l.includes("--bg"))).toBe(false);
	});

	it("refuses on an unreadable re-read rather than guessing headroom, naming the member and offering --force-memory as the way out", async () => {
		stubClaude({});
		fs.rmSync(fx.meminfo);
		const r = await runCore(["sonnet", "/implement 341"]);
		expect(r.code).toBe(0);
		expect(r.stderr).toContain("REFUSED: /implement 341");
		expect(r.stderr).toContain("--force-memory overrides a memory one");
		expect(readArgvLines().some((l) => l.includes("--bg"))).toBe(false);
	});

	it("--force-memory skips the memory re-read and launches anyway", async () => {
		stubClaude({
			agentsJson: agentsListing(true),
		});
		fs.writeFileSync(fx.meminfo, "MemAvailable:    10 kB\n");
		const r = await runCore(["--force-memory", "sonnet", "/implement 341"]);
		expect(r.code).toBe(0);
		expect(r.stderr).not.toContain("REFUSED: /implement 341");
		expect(readArgvLines().some((l) => l.includes("--bg"))).toBe(true);
	});

	it("never re-reads under --dry-run", async () => {
		stubClaude({});
		fs.writeFileSync(fx.meminfo, "MemAvailable:    10 kB\n");
		const r = await runCore(["--dry-run", "sonnet", "/implement 341"]);
		expect(r.code).toBe(0);
		expect(r.stderr).not.toContain("REFUSED: /implement 341");
		expect(r.stdout).toContain("would launch");
	});
});

describe("the refill loop's control, re-read before each member (#6540)", () => {
	const buildControl = (over: object = {}) =>
		JSON.stringify({
			runFrom: 0,
			stopRequested: false,
			seats: [],
			scope: { mode: "normal", repos: [], goal: null },
			...over,
		});

	it("launches no member after a launch hold lands mid-batch, naming the hold", async () => {
		stubClaude({});
		const file = path.join(fx.dir, "control.json");
		fs.writeFileSync(file, buildControl());
		const holder = "0f6c2a9e-3b1d-4e57-9a28-7c4d1e5b6f30";
		const r = await runCore(
			["sonnet", "/implement 341", "opus", "/wayfinder 1114"],
			{ WFC_DISPATCH_LOOP_CONTROL: file },
			{
				sleep: () =>
					fs.writeFileSync(
						file,
						buildControl({
							launchHold: { holder, until: Date.now() + 60_000 },
						}),
					),
			},
		);
		expect(r.code).toBe(0);
		expect(readLaunches()).toHaveLength(1);
		expect(r.stderr).toContain(
			"REFUSED: /wayfinder 1114 — not launching this member.\n  the refill loop's control bars it: launches held by a manual /pick-next until ",
		);
	});
});

describe("the lander read on the re-read (#2889)", () => {
	const refused = async () => {
		stubClaude({ agentsJson: agentsListing(true) });
		fs.writeFileSync(fx.meminfo, "MemAvailable:    600000 kB\n");
		return (await runCore(["sonnet", "/implement 341"])).stderr;
	};

	it("reads the fixture's queue, never the machine's own landers", async () => {
		expect(await refused()).not.toMatch(/\d+ lander/);
	});

	it("counts a lander queued in the fixture's queue", async () => {
		const queue = path.join(fx.dir, "wfc-suite-queue");
		fs.mkdirSync(queue);
		fs.writeFileSync(
			path.join(queue, `wfc-suite-queue-${process.pid}.json`),
			JSON.stringify({ pid: process.pid, at: 1, role: "lander" }),
		);
		expect(await refused()).toMatch(/\d+ lander/);
	});
});
