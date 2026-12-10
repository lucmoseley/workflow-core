import { afterEach, describe, expect, it, vi } from "vitest";
import { WAIT_CEILING_MS, waitUntil } from "./wait-for.ts";

afterEach(() => {
	vi.restoreAllMocks();
});

describe("waitUntil", () => {
	it("resolves with the check's value once the check passes", async () => {
		let calls = 0;
		const got = await waitUntil(
			"the third call",
			() => (++calls >= 3 ? `call ${calls}` : null),
			{ intervalMs: 1 },
		);
		expect(got).toBe("call 3");
	});

	it("treats a check that returns false as not yet", async () => {
		let calls = 0;
		await waitUntil("a true", () => ++calls >= 2, { intervalMs: 1 });
		expect(calls).toBe(2);
	});

	it("treats a check that returns null as not yet, and undefined as passed", async () => {
		let calls = 0;
		await waitUntil("a value", () => (++calls >= 2 ? undefined : null), {
			intervalMs: 1,
		});
		expect(calls).toBe(2);
	});

	it("passes an assertion-style check once it stops throwing", async () => {
		let n = 0;
		await waitUntil(
			"n to reach 2",
			() => {
				n++;
				expect(n).toBe(2);
			},
			{ intervalMs: 1 },
		);
		expect(n).toBe(2);
	});

	it("rejects on timeout with a message naming what it waited for", async () => {
		await expect(
			waitUntil("the never", () => false, { timeoutMs: 20, intervalMs: 1 }),
		).rejects.toThrow(/^timed out waiting for the never: got false$/);
	});

	it("surfaces an assertion-style check's last assertion error", async () => {
		await expect(
			waitUntil("a match", () => expect("seen").toBe("wanted"), {
				timeoutMs: 20,
				intervalMs: 1,
			}),
		).rejects.toThrow(
			/^timed out waiting for a match: expected 'seen' to be 'wanted'/,
		);
	});

	it("defaults its timeout to the shared ceiling", async () => {
		const waitFor = vi.spyOn(vi, "waitFor");
		await waitUntil("a yes", () => true);
		expect(waitFor.mock.calls[0]?.[1]).toMatchObject({
			timeout: WAIT_CEILING_MS,
		});
	});
});
