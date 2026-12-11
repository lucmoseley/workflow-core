import { vi } from "vitest";
import { TEST_TIMEOUT_MS } from "./test-ceiling.js";

// guess, #2674
export const WAIT_CEILING_MS = 20_000;
// guess, #5529
export const WAIT_POLL_MS = 50;

if (WAIT_CEILING_MS >= TEST_TIMEOUT_MS)
	throw new Error("a wait's ceiling must sit under the per-test timeout");

export async function waitUntil<T>(
	what: string,
	check: () => T | Promise<T>,
	{ timeoutMs = WAIT_CEILING_MS, intervalMs = WAIT_POLL_MS } = {},
): Promise<T> {
	try {
		return await vi.waitFor(
			async () => {
				const value = await check();
				if (value === false || value === null) throw new Error(`got ${value}`);
				return value;
			},
			{ timeout: timeoutMs, interval: intervalMs },
		);
	} catch (e) {
		const last = e instanceof Error ? e.message : String(e);
		throw new Error(`timed out waiting for ${what}: ${last}`, { cause: e });
	}
}
