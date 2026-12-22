// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { dispatchFixture, ROUTING } from "./lib/dispatch-sessions-testkit.ts";

const fx = dispatchFixture();
const {
	stubClaude,

	launchArgv,

	runCore,
} = fx;

describe("the model table (lib/model-table.js, #4919), on the fixture routing file", () => {
	const burnOn = () => fs.writeFileSync(path.join(fx.dir, "burn-mode"), "");

	it.each([
		["opus[1m]", "opus[1m]"],
		["sonnet", "test-opus-2[1m]"],
	])(
		"launches %s by the standard row with burn mode on",
		async (spelling, to) => {
			stubClaude({});
			burnOn();
			const r = await runCore([spelling, "/wayfinder 341"], ROUTING);
			expect(r.code).toBe(0);
			expect(r.stderr).not.toContain("burn mode");
			expect(launchArgv()).toContain(`--model ${to}`);
		},
	);

	it("launches a spelling the routing file does not know as written, naming no remap", async () => {
		stubClaude({});
		burnOn();
		const r = await runCore(["claude-sonnet-4-5", "/implement 341"], ROUTING);
		expect(r.stderr).not.toContain("claude-sonnet-4-5 ->");
		expect(launchArgv()).toContain("--model claude-sonnet-4-5");
	});
});
