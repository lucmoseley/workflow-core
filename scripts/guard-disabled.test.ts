// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
	disabledHostFixture,
	disabledName,
	GUARDS,
	run,
} from "./lib/guard-disabled-testkit.ts";

disabledHostFixture();

describe("the disabled switch", () => {
	it("finds the wired guards", () => {
		expect(GUARDS.length).toBeGreaterThanOrEqual(13);
	});

	it.each(GUARDS)("%s stands down where the host disables it", (guard) => {
		expect(run(guard, [disabledName(guard)])).toEqual({
			status: 0,
			stdout: "",
			ran: false,
		});
	});
});
