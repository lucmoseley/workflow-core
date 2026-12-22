// @vitest-environment node

import { expect, it } from "vitest";
import {
	queue,
	RESULT,
	readBlockingHooks,
} from "./lib/stop-guards-queued-job-testkit.ts";

it("lets a background job end on `result:` with its queue ref unlanded, through every Stop hook (#5501; pair: blocks a background job's `waiting:` with its queue ref unlanded)", () => {
	queue();
	expect(readBlockingHooks(RESULT)).toEqual([]);
});
