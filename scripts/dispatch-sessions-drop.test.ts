// @vitest-environment node
import { describe, expect, it } from "vitest";
import { dispatchFixture } from "./lib/dispatch-sessions-testkit.ts";

const fx = dispatchFixture();
const { stubClaude, readLaunches, runCore } = fx;

describe("a set with one member already dispatched", () => {
	it("launches the clean members instead of refusing the whole set", async () => {
		stubClaude({});
		await runCore(["sonnet", "/implement 341"]);
		const second = await runCore([
			"sonnet",
			"/implement 341",
			"opus",
			"/wayfinder 1114",
		]);
		expect(second.code).toBe(0);
		expect(readLaunches().filter((l) => l.includes("1114"))).toHaveLength(1);
		expect(readLaunches().filter((l) => l.includes("341"))).toHaveLength(1);
	});

	it("names the member it dropped, so a quieter launch is still visible", async () => {
		stubClaude({});
		await runCore(["sonnet", "/implement 341"]);
		const second = await runCore([
			"sonnet",
			"/implement 341",
			"opus",
			"/wayfinder 1114",
		]);
		expect(second.stderr).toContain("dropped: /implement 341");
		expect(second.stdout).toContain("Launching 1 of 2 set(s)");
	});

	it("drops by member, so an unrelated issue in the same prompt goes too", async () => {
		stubClaude({});
		await runCore(["sonnet", "/implement 341"]);
		const second = await runCore([
			"sonnet",
			"/implement 341 353",
			"opus",
			"/wayfinder 1114",
		]);
		expect(second.stderr).toContain("dropped: /implement 341 353");
		expect(readLaunches().filter((l) => l.includes("353"))).toHaveLength(0);
	});
});
