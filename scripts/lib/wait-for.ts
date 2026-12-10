import { expect, vi } from "vitest";

// guess: far past any condition a test waits on, under the 90 s testTimeout, #7389
export const WAIT_CEILING_MS = 30_000;
// guess, #5529
export const WAIT_POLL_MS = 50;
export const WAIT_OPTIONS = {
	timeout: WAIT_CEILING_MS,
	interval: WAIT_POLL_MS,
};

export const waitFor = (
	what: string,
	ready: () => boolean,
	{ timeout = WAIT_CEILING_MS, interval = WAIT_POLL_MS } = {},
) =>
	vi.waitFor(
		() => expect(ready(), `timed out waiting for ${what}`).toBe(true),
		{ timeout, interval },
	);
