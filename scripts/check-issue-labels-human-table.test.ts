// @vitest-environment node

import { describe, expect, it } from "vitest";
import HUMAN_BODIES from "./fixtures/takes-human-bodies.json" with {
	type: "json",
};
import { CLOSE, run, stubGh } from "./lib/issue-labels-testkit.ts";

const FAULT_TAGS = new Set(
	HUMAN_BODIES.map((b) => b.verdict).filter((v) => v !== "pass"),
);

describe("a takes:human body against the shared table", () => {
	it.each(HUMAN_BODIES)("$reason", async ({ body, verdict }) => {
		const r = await run(
			[],
			stubGh([{ number: 246, labels: ["takes:human"], body }]),
		);
		if (verdict === "pass") {
			expect(r.status).toBe(0);
			return;
		}
		expect(r.status).toBe(1);
		expect(r.out).toContain(verdict);
		expect(r.out).toContain("#246");
		for (const other of [...FAULT_TAGS].filter((t) => t !== verdict))
			expect(r.out).not.toContain(other);
	});

	it("names both ways out of NOT-A-FOUNDER-ACT, and the relabel where neither holds, in its fix line", async () => {
		const r = await run(
			[],
			stubGh([
				{
					number: 247,
					labels: ["takes:human"],
					body: `**Outside Claude Code:** look up the dorm prices on the Bunkward site.${CLOSE}`,
				},
			]),
		);
		expect(r.out).toContain("name the act from the list");
		expect(r.out).toContain("add a `Tried:` list of at least 3 methods run");
		expect(r.out).toContain("relabel takes:implement");
	});
});
