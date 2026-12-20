// @vitest-environment node
import fs from "node:fs";
import { describe, expect, it } from "vitest";
import {
	agentsListing,
	dispatchFixture,
} from "./lib/dispatch-sessions-testkit.ts";
import { buildLoadavgLine } from "./lib/proc-fake.ts";
import { writePsStub } from "./lib/ps-stub.ts";

const fx = dispatchFixture();
const { stubClaude, readArgvLines, runCore } = fx;

describe("a CPU load hold at the re-read (#830, #834)", () => {
	const WellOverLoadCeiling = 60;
	const overloaded = () =>
		fs.writeFileSync(fx.loadavg, buildLoadavgLine(WellOverLoadCeiling));

	it("names the load remedy, and neither the memory one nor the roster", async () => {
		stubClaude({});
		overloaded();
		const r = await runCore(["sonnet", "/implement 341"]);
		expect(r.code).toBe(0);
		expect(r.stderr).toContain("REFUSED: /implement 341");
		expect(r.stderr).toContain("A CPU load hold");
		expect(r.stderr).toContain("WFC_LOAD_CEILING=0");
		expect(r.stderr).toContain(
			"re-run this member later with the same command",
		);
		expect(r.stderr).toContain("rule:load-wait");
		expect(r.stderr).not.toContain("/proc/loadavg");
		expect(r.stderr).not.toContain("--force-memory overrides a memory one");
		expect(r.stderr).not.toContain("check-ghost-jobs.js");
		expect(readArgvLines().some((l) => l.includes("--bg"))).toBe(false);
	});

	it("names both remedies where memory holds as well", async () => {
		stubClaude({ agentsJson: agentsListing(true) });
		fs.writeFileSync(fx.meminfo, "MemAvailable:    10 kB\n");
		overloaded();
		const r = await runCore(["sonnet", "/implement 341"]);
		expect(r.code).toBe(0);
		expect(r.stderr).toContain("A CPU load hold");
		expect(r.stderr).toContain("--force-memory overrides a memory one");
	});

	it("keeps the CPU limb armed under --force-memory", async () => {
		stubClaude({});
		overloaded();
		const r = await runCore(["--force-memory", "sonnet", "/implement 341"]);
		expect(r.code).toBe(0);
		expect(r.stderr).toContain("REFUSED: /implement 341");
		expect(r.stderr).toContain("A CPU load hold");
		expect(readArgvLines().some((l) => l.includes("--bg"))).toBe(false);
	});

	it("--force --force-memory still holds on load", async () => {
		stubClaude({});
		overloaded();
		const r = await runCore([
			"--force",
			"--force-memory",
			"sonnet",
			"/implement 341",
		]);
		expect(r.code).toBe(0);
		expect(r.stderr).toContain("A CPU load hold");
		expect(readArgvLines().some((l) => l.includes("--bg"))).toBe(false);
	});

	it("warns, and launches, where --force-memory cannot read the load, naming the member and the load as unknown", async () => {
		stubClaude({});
		fs.rmSync(fx.loadavg);
		const r = await runCore(["--force-memory", "sonnet", "/implement 341"]);
		expect(r.code).toBe(0);
		expect(r.stderr).toContain("WARNING: /implement 341");
		expect(r.stderr).toMatch(/cpu load\s+unknown/);
		expect(readArgvLines().some((l) => l.includes("--bg"))).toBe(true);
	});
});

describe("a CPU session hold at the re-read (#2141)", () => {
	const buildFull = () => ({
		WFC_PS: writePsStub(fx.dir, ["900 1000 claude bg-pty-host --session x"], {
			name: "ps-one-host",
		}),
		WFC_SESSION_CEILING: "1",
	});

	it("names the session remedy, and neither the memory one nor the roster", async () => {
		stubClaude({});
		const r = await runCore(["sonnet", "/implement 341"], buildFull());
		expect(r.code).toBe(0);
		expect(r.stderr).toContain("REFUSED: /implement 341");
		expect(r.stderr).toContain("A CPU session hold");
		expect(r.stderr).toContain("WFC_SESSION_CEILING=0");
		expect(r.stderr).not.toContain("A CPU load hold");
		expect(r.stderr).not.toContain("--force-memory overrides a memory one");
		expect(readArgvLines().some((l) => l.includes("--bg"))).toBe(false);
	});

	it("names both remedies where memory holds as well", async () => {
		stubClaude({ agentsJson: agentsListing(true) });
		fs.writeFileSync(fx.meminfo, "MemAvailable:    10 kB\n");
		const r = await runCore(["sonnet", "/implement 341"], buildFull());
		expect(r.stderr).toContain("A CPU session hold");
		expect(r.stderr).toContain("--force-memory overrides a memory one");
	});

	it("keeps the session ceiling armed under --force-memory", async () => {
		stubClaude({});
		const r = await runCore(
			["--force-memory", "sonnet", "/implement 341"],
			buildFull(),
		);
		expect(r.stderr).toContain("A CPU session hold");
		expect(readArgvLines().some((l) => l.includes("--bg"))).toBe(false);
	});

	it("warns, and launches, where --force-memory cannot count the sessions", async () => {
		stubClaude({});
		const r = await runCore(["--force-memory", "sonnet", "/implement 341"], {
			WFC_PS: writePsStub(fx.dir, [], { name: "ps-failing", fails: true }),
		});
		expect(r.stderr).toContain("WARNING: /implement 341");
		expect(r.stderr).toMatch(/cpu sessions\s+unknown/);
		expect(readArgvLines().some((l) => l.includes("--bg"))).toBe(true);
	});
});
