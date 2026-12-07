import { describe, expect, it } from "vitest";
import { isLandingRepair } from "./landing-repair.mts";

describe("isLandingRepair (#7133)", () => {
	const writing = (...writeSet: string[]) =>
		isLandingRepair({ labels: [], writeSet });

	it("takes a write-set of lander code and its tests, .js or .mts", () => {
		expect(
			writing("scripts/lib/lander-git.js", "scripts/lib/lander-git.test.ts"),
		).toBe(true);
		expect(
			writing(
				"scripts/lib/queue-lander-x.mts",
				"scripts/lib/queue-lander-x.test.ts",
			),
		).toBe(true);
	});

	it("takes no empty write-set, nor one reaching past the lander", () => {
		expect(writing()).toBe(false);
		expect(
			writing("scripts/lib/lander-git.js", "scripts/lib/refill-decide.js"),
		).toBe(false);
	});

	it("takes a queue alarm by its two labels together", () => {
		const alarm = ["origin:lander-script", "urgent"];
		expect(isLandingRepair({ labels: alarm })).toBe(true);
		expect(isLandingRepair({ labels: ["origin:lander-script"] })).toBe(false);
	});
});
