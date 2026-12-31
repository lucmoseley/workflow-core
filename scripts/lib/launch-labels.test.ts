// @vitest-environment node
import { describe, expect, it } from "vitest";
import { withDesignPlugin } from "./launch-labels.mts";

describe("withDesignPlugin (#8183)", () => {
	it("adds impeccable to an overflow seat's settings, keeping its key helper and other plugins", () => {
		const merged = JSON.parse(
			withDesignPlugin(
				JSON.stringify({
					apiKeyHelper: "helper",
					enabledPlugins: { "other@x": true },
				}),
			),
		);
		expect(merged).toEqual({
			apiKeyHelper: "helper",
			enabledPlugins: { "other@x": true, "impeccable@impeccable": true },
		});
	});
});
