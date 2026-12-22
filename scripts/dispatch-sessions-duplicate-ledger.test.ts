// @vitest-environment node
import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { dispatchFixture } from "./lib/dispatch-sessions-testkit.ts";

const fx = dispatchFixture();
const { stubClaude, runCore, ledger } = fx;

describe("the duplicate gate (mantahostels#1337)", () => {
	it("records nothing when claude refuses to start", async () => {
		stubClaude({ launchFails: true });
		const r = await runCore(["/implement 341"]);
		expect(fs.existsSync(ledger())).toBe(false);
		expect(r.stderr).toContain("not recorded as launched");
	});

	it("records the launch when claude starts", async () => {
		stubClaude({});
		await runCore(["/implement 341"]);
		expect(fs.readFileSync(ledger(), "utf8")).toContain("341");
	});

	it("records each launch, so a later run can tell a plan from a launch", async () => {
		stubClaude({});
		await runCore(["/implement 341", "/wayfinder 1114"]);
		const lines = fs
			.readFileSync(ledger(), "utf8")
			.trim()
			.split("\n")
			.map((l) => JSON.parse(l));
		expect(lines.map((l) => l.issues)).toEqual([[341], [1114]]);
	});
});
