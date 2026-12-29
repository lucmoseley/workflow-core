// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { dispatchFixture } from "./lib/dispatch-sessions-testkit.ts";

const fx = dispatchFixture();
const { stubClaude, launchArgv, runCore } = fx;

const ROUTING = path.join(__dirname, "fixtures/model-routing/fixture.json");

const launchUnderFixture = async (args: string[]) => {
	const routing = JSON.parse(fs.readFileSync(ROUTING, "utf8"));
	routing.modes.standard.route.sonnet.effort = "medium";
	const file = path.join(fx.dir, "routing.json");
	fs.writeFileSync(file, JSON.stringify(routing));
	vi.stubEnv("WFC_MODEL_ROUTING", file);
	try {
		return await runCore(args);
	} finally {
		vi.unstubAllEnvs();
	}
};

it("launches a build session on the routing file's build row while burn mode is off", async () => {
	stubClaude({});
	const r = await launchUnderFixture(["/implement 341"]);
	expect(r.code).toBe(0);
	expect(launchArgv()).toContain(
		"--bg --model test-fable-1[1m] --effort low -- /implement 341",
	);
});

it.each([
	["/wayfinder 1114", "off"],
	["/triage 1114", "off"],
	["/wayfinder 1114", "on"],
	["/implement 341", "on"],
])(
	"launches %s on the settings default, naming no model or effort, burn mode %s",
	async (prompt, burn) => {
		stubClaude({});
		if (burn === "on") fs.writeFileSync(path.join(fx.dir, "burn-mode"), "");
		const r = await launchUnderFixture([prompt]);
		expect(r.code).toBe(0);
		expect(launchArgv()).not.toMatch(/--(model|effort)\b/);
	},
);

it("refuses every launch where the routing file will not load", async () => {
	stubClaude({});
	const broken = path.join(fx.dir, "routing.json");
	fs.writeFileSync(broken, "{");
	vi.stubEnv("WFC_MODEL_ROUTING", broken);
	const r = await runCore(["/implement 341"]);
	vi.unstubAllEnvs();
	expect(r.code).toBe(1);
	expect(r.stderr).toContain(`REFUSED: ${broken}`);
	expect(launchArgv()).toBe(undefined);
});
