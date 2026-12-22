// @vitest-environment node
import { describe, expect, it } from "vitest";
import { dispatchFixture, ROUTING } from "./lib/dispatch-sessions-testkit.ts";

const fx = dispatchFixture();
const { stubClaude, launchArgv, readArgvLines, runCore } = fx;

describe("the advisor flag", () => {
	it("attaches an Opus advisor to a launch the routing runs as Haiku (mantahostels#1102, #4919)", async () => {
		stubClaude({});
		const r = await runCore(["haiku", "/implement 341"], ROUTING);
		expect(r.code).toBe(0);
		const launch = launchArgv();
		expect(launch).toContain("--model haiku");
		expect(launch).toContain("--advisor opus");
	});

	it("attaches no advisor to a launch the routing moves to Opus", async () => {
		stubClaude({});
		const r = await runCore(["sonnet", "/implement 341"], ROUTING);
		expect(r.code).toBe(0);
		const launch = launchArgv();
		expect(launch).toContain("--model test-opus-2[1m]");
		expect(launch).not.toContain("--advisor");
	});

	it("attaches no advisor to an Opus launch (mantahostels#1102)", async () => {
		stubClaude({});
		await runCore(["opus", "/wayfinder 1114"], ROUTING);
		const launch = launchArgv();
		expect(launch).not.toContain("--advisor");
	});

	it("honours --no-advisor", async () => {
		stubClaude({});
		await runCore(["--no-advisor", "haiku", "/implement 341"], ROUTING);
		const launch = launchArgv();
		expect(launch).toContain("--model haiku");
		expect(launch).not.toContain("--advisor");
	});

	it("honours --no-advisor on a spelling only the routing file's other names know (mantahostels#1199)", async () => {
		stubClaude({});
		const r = await runCore(
			["--no-advisor", "test-haiku-0", "/implement 341"],
			ROUTING,
		);
		expect(r.code).toBe(0);
		const launch = launchArgv();
		expect(launch).toContain("--model test-haiku-1[1m]");
		expect(launch).not.toContain("--advisor");
	});

	it("takes the advisor model from WFC_DISPATCH_ADVISOR", async () => {
		stubClaude({});
		const r = await fx.runCore(["--dry-run", "haiku", "/implement 341"], {
			...ROUTING,
			WFC_DISPATCH_ADVISOR: "fable",
		});
		expect(r.code).toBe(0);
		const probe = readArgvLines().find((l) => l.includes("--debug-file"));
		expect(probe).toContain("--advisor fable");
	});
});
