// @vitest-environment node

import { describe, expect, it } from "vitest";
import HUMAN_BODIES from "./fixtures/takes-human-bodies.json" with {
	type: "json",
};
import { run, stubGh } from "./lib/issue-labels-testkit.ts";

describe("a takes:human body the shared table passes", () => {
	it.each(HUMAN_BODIES.filter((b) => b.verdict === "pass"))(
		"$reason",
		async ({ body }) => {
			const r = await run(
				[],
				stubGh([{ number: 246, labels: ["takes:human"], body }]),
			);
			expect(r.status).toBe(0);
		},
	);
});
