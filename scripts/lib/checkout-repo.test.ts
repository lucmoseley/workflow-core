// @vitest-environment node

import { expect, it } from "vitest";
import { fetchShared } from "./checkout-repo.js";

const WORST_MEASURED_FETCH_MS = 71_300;

it("runs the shared fetch under a timeout the slowest measured loaded-machine fetch meets (#7861)", () => {
	const timeouts: (number | undefined)[] = [];
	fetchShared("/repo", (args, _cwd, timeout) => {
		expect(args[0]).toBe("fetch");
		timeouts.push(timeout);
		return "";
	});
	expect(timeouts).toHaveLength(1);
	expect(timeouts[0]).toBeGreaterThan(WORST_MEASURED_FETCH_MS);
});
