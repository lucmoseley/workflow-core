// @vitest-environment node

import { expect, it } from "vitest";
import {
	PRICED_OPTIONS,
	queue,
	RESULT,
	readBlockingHooks,
	UNPUSHED_COMMITS,
} from "./lib/stop-guards-queued-job-testkit.ts";

const hasHook = (hooks: string[], script: string) =>
	hooks.some((h) => h.includes(`/scripts/${script} `));

it("blocks a background job's `waiting:` with its queue ref unlanded, through guard-priced-options.js", () => {
	queue();
	const hooks = readBlockingHooks("Pushed.\n\nwaiting: the lander.");
	expect(hasHook(hooks, PRICED_OPTIONS)).toBe(true);
});

it("warns a background job of a commit not yet on its queue ref, through guard-unpushed-commits.js", () => {
	expect(hasHook(readBlockingHooks(RESULT), UNPUSHED_COMMITS)).toBe(true);
});
