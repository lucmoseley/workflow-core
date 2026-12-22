// @vitest-environment node
import { describe, expect, it } from "vitest";
import { dispatchFixture } from "./lib/dispatch-sessions-testkit.ts";

const fx = dispatchFixture();
const { stubClaude, readLaunches, runCore } = fx;

describe("the duplicate gate (mantahostels#1337)", () => {
	it("refuses a second launch of an issue it already launched, naming the issue", async () => {
		stubClaude({});
		await runCore(["sonnet", "/implement 341"]);
		const again = await runCore(["sonnet", "/implement 341"]);
		expect(again.code).toBe(4);
		expect(again.stderr).toContain("already dispatched");
		expect(again.stderr).toContain("#341");
	});

	it("launches nothing on that refusal", async () => {
		stubClaude({});
		await runCore(["sonnet", "/implement 341"]);
		expect(readLaunches()).toHaveLength(1);
		await runCore(["sonnet", "/implement 341"]);
		expect(readLaunches()).toHaveLength(1);
	});

	it("leaves an unrelated issue alone", async () => {
		stubClaude({});
		await runCore(["sonnet", "/implement 341"]);
		expect((await runCore(["sonnet", "/implement 999"])).code).toBe(0);
	});
});
