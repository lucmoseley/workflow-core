// @vitest-environment node
import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { dispatchFixture } from "./lib/dispatch-sessions-testkit.ts";

const fx = dispatchFixture();
const { stubClaude, runCore, run, ledger } = fx;

describe("a set with one member already dispatched", () => {
	it("records only the members it actually launched", async () => {
		stubClaude({});
		await runCore(["sonnet", "/implement 341"]);
		await runCore(["sonnet", "/implement 341", "opus", "/wayfinder 1114"]);
		const issues = fs
			.readFileSync(ledger(), "utf8")
			.trim()
			.split("\n")
			.map((l) => JSON.parse(l).issues);
		expect(issues).toEqual([[341], [1114]]);
	});

	it("still exits 4 when every member is already dispatched", () => {
		stubClaude({});
		run(["sonnet", "/implement 341", "opus", "/wayfinder 1114"]);
		const again = run(["sonnet", "/implement 341", "opus", "/wayfinder 1114"]);
		expect(again.code).toBe(4);
		expect(again.stderr).toContain("every member of this set");
	});

	it("refuses a launch prompt containing a newline, which would desync the drop list", async () => {
		stubClaude({});
		const r = await runCore(["sonnet", "/implement 341\n/wayfinder 1114"]);
		expect(r.code).toBe(2);
		expect(r.stderr).toContain("may not contain a newline");
	});
});
