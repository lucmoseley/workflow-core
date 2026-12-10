// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { remoteBackoffMs } from "./network-fault.js";

describe("remoteBackoffMs (#7386)", () => {
	it.each([
		["a garbled override", "soon", 4000],
		["no override", undefined, 4000],
		["a valid override", "10", 10],
	])(
		"backs off from %s, jittered within half either side",
		(_, value, base) => {
			vi.stubEnv("WFC_REMOTE_BACKOFF_MS", value);
			const ms = remoteBackoffMs(2);
			expect(ms).toBeGreaterThanOrEqual(base * 2 * 0.5);
			expect(ms).toBeLessThan(base * 2 * 1.5);
		},
	);

	it("takes an override of 0", () => {
		vi.stubEnv("WFC_REMOTE_BACKOFF_MS", "0");
		expect(remoteBackoffMs(2)).toBe(0);
	});
});
