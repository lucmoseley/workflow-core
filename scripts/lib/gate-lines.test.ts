// @vitest-environment node
import { describe, expect, expectTypeOf, it } from "vitest";
import { buildGateLines } from "./gate-lines.mts";
import { resolveGate } from "./issue-gate.js";

describe("buildGateLines", () => {
	it("writes the two lines the gate reader takes apart again", () => {
		const gate = {
			condition: "the job has run",
			check: "node scripts/x.mts --count 2>&1",
			abandonIf: "the job is gone",
		};
		const lines = buildGateLines({ ...gate, basis: "an event" });
		expect(resolveGate(lines.join("\n"))).toMatchObject({
			gateOn: {
				condition: gate.condition,
				command: `\`${gate.check}\``,
				abandonIf: gate.abandonIf,
			},
			basis: "an event",
			gateOnHolds: true,
		});
	});

	it("does not type-check without a check", () => {
		expectTypeOf<
			Omit<Parameters<typeof buildGateLines>[0], "check">
		>().not.toExtend<Parameters<typeof buildGateLines>[0]>();
	});
});
