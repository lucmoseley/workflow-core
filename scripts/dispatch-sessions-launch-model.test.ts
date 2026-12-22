// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { dispatchFixture } from "./lib/dispatch-sessions-testkit.ts";

const fx = dispatchFixture();
const { stubClaude, launchArgv, runCore } = fx;

it.each(["off", "on"])(
	"launches a session on the settings default, naming no model or effort, burn mode %s",
	async (burn) => {
		stubClaude({});
		if (burn === "on") fs.writeFileSync(path.join(fx.dir, "burn-mode"), "");
		const r = await runCore(["/wayfinder 1114"]);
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
