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

	it("launches a member the standard row moves as the target's id with [1m], naming the remap", async () => {
		stubClaude({});
		const r = await runCore(["sonnet", "/implement 341"], ROUTING);
		expect(r.code).toBe(0);
		expect(r.stderr).toContain("model table: sonnet -> test-opus-2[1m]");
		expect(launchArgv()).toContain("--model test-opus-2[1m]");
	});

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

	it("launches a spelling its row keeps on its own alias as written", async () => {
		stubClaude({});
		const r = await runCore(["opus[1m]", "/wayfinder 341"], ROUTING);
		expect(r.stderr).not.toContain("model table");
		expect(launchArgv()).toContain("--model opus[1m]");
	});

	it("refuses every launch where the routing file will not load", async () => {
		stubClaude({});
		const broken = path.join(fx.dir, "routing.json");
		fs.writeFileSync(broken, "{");
		const r = await runCore(["haiku", "/implement 341"], {
			WFC_MODEL_ROUTING: broken,
		});
		expect(r.code).toBe(1);
		expect(r.stderr).toContain("cannot read the routing file");
		expect(launchArgv()).toBe(undefined);
	});
});

describe("the model flag", () => {
	it("passes no --model for a bare opus, keeping the configured default (mantahostels#1093)", async () => {
		stubClaude({});
		await runCore(["opus", "/wayfinder 1114"]);
		const launch = launchArgv();
		expect(launch).not.toContain("--model");
	});

	it("passes an explicit opus[1m] through verbatim", async () => {
		stubClaude({});
		await runCore(["opus[1m]", "/wayfinder 1114"]);
		const launch = launchArgv();
		expect(launch).toContain("--model opus[1m]");
	});
});
