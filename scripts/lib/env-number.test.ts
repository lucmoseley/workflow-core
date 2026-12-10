// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { envNumber } from "./env-number.mts";

const KNOB = "WFC_TEST_ENV_NUMBER";

describe("envNumber", () => {
	it("takes a valid override over the fallback", () => {
		vi.stubEnv(KNOB, "30000");
		expect(envNumber(KNOB, 6000)).toBe(30_000);
	});

	it.each([undefined, "", "  ", "soon", "NaN", "-1", "0", "Infinity"])(
		"keeps the fallback for %j, so a garbled override never reaches a count or a ceiling",
		(value) => {
			vi.stubEnv(KNOB, value);
			expect(envNumber(KNOB, 6000)).toBe(6000);
		},
	);

	it.each(["1e3", "0x10", ".5", "+5", "5.", "0250"])(
		"keeps the fallback for the non-decimal spelling %j, where the plain decimal override above is taken (#7567)",
		(value) => {
			vi.stubEnv(KNOB, value);
			expect(envNumber(KNOB, 6000)).toBe(6000);
		},
	);

	it("takes a fraction with a leading zero where whole numbers are not required", () => {
		vi.stubEnv(KNOB, "0.5");
		expect(envNumber(KNOB, 6000)).toBe(0.5);
	});

	it("takes 0 where zero is allowed, but still refuses a negative", () => {
		vi.stubEnv(KNOB, "0");
		expect(envNumber(KNOB, 6000, { allowZero: true })).toBe(0);
		vi.stubEnv(KNOB, "-1");
		expect(envNumber(KNOB, 6000, { allowZero: true })).toBe(6000);
	});

	it("keeps the fallback for a fraction under integer, and takes a whole number", () => {
		vi.stubEnv(KNOB, "2.5");
		expect(envNumber(KNOB, 4, { integer: true })).toBe(4);
		vi.stubEnv(KNOB, "3.0");
		expect(envNumber(KNOB, 4, { integer: true })).toBe(4);
		vi.stubEnv(KNOB, "3");
		expect(envNumber(KNOB, 4, { integer: true })).toBe(3);
	});

	it("keeps the fallback at the upper bound, and takes a value just under it", () => {
		vi.stubEnv(KNOB, "100");
		expect(envNumber(KNOB, 100, { below: 100 })).toBe(100);
		vi.stubEnv(KNOB, "120");
		expect(envNumber(KNOB, 100, { below: 100 })).toBe(100);
		vi.stubEnv(KNOB, "99");
		expect(envNumber(KNOB, 100, { below: 100 })).toBe(99);
	});

	it("reads an injected env rather than process.env", () => {
		vi.stubEnv(KNOB, "7");
		expect(envNumber(KNOB, 6000, { env: { [KNOB]: "8" } })).toBe(8);
		expect(envNumber(KNOB, 6000, { env: {} })).toBe(6000);
	});
});
