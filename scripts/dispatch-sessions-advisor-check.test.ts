// @vitest-environment node
import { describe, expect, it } from "vitest";
import { dispatchFixture } from "./lib/dispatch-sessions-testkit.ts";

const fx = dispatchFixture();
const { stubClaude, readArgvLines, runCore } = fx;

describe("the advisor check", () => {
	it("reports the advisor live on this machine (mantahostels#1102)", async () => {
		stubClaude({});
		const r = await runCore(["sonnet", "/implement 341"]);
		expect(r.stdout).toContain("Advisor available");
	});

	it("warns, and still launches, when the advisor did not attach (mantahostels#1102)", async () => {
		stubClaude({ advisorAttaches: false });
		const r = await runCore(["sonnet", "/implement 341"]);
		expect(r.code).toBe(0);
		expect(r.stderr).toContain("the advisor is not live here");
		expect(readArgvLines().some((l) => l.includes("--bg"))).toBe(true);
	});

	it("relays the CLI's own reason when it gave one", async () => {
		stubClaude({
			advisorAttaches: false,
			advisorReason: "The model X does not support the advisor tool.",
		});
		const r = await runCore(["sonnet", "/implement 341"]);
		expect(r.stderr).toContain("does not support the advisor tool");
	});

	it("says nothing about the advisor when no Sonnet session is in the set", async () => {
		stubClaude({ advisorAttaches: false });
		const r = await runCore(["opus", "/wayfinder 1114"]);
		expect(r.stdout).not.toContain("Advisor");
		expect(r.stderr).not.toContain("advisor");
	});
});
