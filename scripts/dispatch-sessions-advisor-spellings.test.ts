// @vitest-environment node
import { describe, expect, it } from "vitest";
import { dispatchFixture, ROUTING } from "./lib/dispatch-sessions-testkit.ts";

const fx = dispatchFixture();
const { stubClaude, launchArgv, runCore } = fx;

describe("the advisor flag — spellings by the routing file's one spelling rule (mantahostels#1199)", () => {
	it.each(["haiku[1m]", "test-haiku-1", "test-haiku-0[1m]"])(
		"attaches an advisor, and warns of none, to %s",
		async (spelling) => {
			stubClaude({});
			const r = await runCore([spelling, "/implement 341"], ROUTING);
			expect(r.code).toBe(0);
			expect(r.stderr).not.toContain("unrecognised model spelling");
			expect(launchArgv()).toContain("--advisor opus");
		},
	);

	it("attaches an advisor to an unrecognised spelling, and warns with the way out", async () => {
		stubClaude({});
		const r = await runCore(["some-future-alias", "/implement 341"], ROUTING);
		expect(r.code).toBe(0);
		const launch = launchArgv();
		expect(launch).toContain("--advisor opus");
		expect(r.stderr).toContain(
			"unrecognised model spelling(s): some-future-alias",
		);
		expect(r.stderr).toContain("`also` list in");
		expect(r.stderr).toContain("model-routing.json");
	});
});
