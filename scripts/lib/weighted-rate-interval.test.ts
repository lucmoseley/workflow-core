import { describe, expect, it } from "vitest";
import { weightedRateInterval } from "./weighted-rate-interval.mts";

describe("the 95% interval of a weighted count", () => {
	it.each([
		[0, 0, 3.689],
		[1, 0.0253, 5.572],
		[10, 4.795, 18.39],
	])(
		"is the exact Poisson interval where every weight is 1, at %i faults",
		(count, low, high) => {
			const got = weightedRateInterval([{ weight: 1, count }]);
			expect(got.low).toBeCloseTo(low, 3);
			expect(got.high).toBeCloseTo(high, 2);
		},
	);

	it("takes its zero-fault bound from the widest weight", () => {
		const got = weightedRateInterval([
			{ weight: 0.5, count: 0 },
			{ weight: 2, count: 0 },
		]);
		expect(got.low).toBe(0);
		expect(got.high).toBeCloseTo(7.378, 3);
	});

	it("holds the estimate inside it where weights differ", () => {
		const got = weightedRateInterval([
			{ weight: 0.5, count: 4 },
			{ weight: 3, count: 1 },
		]);
		expect(got.low).toBeLessThan(5);
		expect(got.high).toBeGreaterThan(5);
	});

	it("is empty where nothing was skipped", () => {
		expect(weightedRateInterval([])).toEqual({ low: 0, high: 0 });
	});
});
