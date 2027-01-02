// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
	disabledHostFixture,
	disabledName,
	GUARDS,
	run,
} from "./lib/guard-disabled-testkit.ts";
import { CONTRACT } from "./lib/workflow-core-config.js";

disabledHostFixture();

describe("the disabled switch", () => {
	describe.each(GUARDS)("%s", (guard) => {
		it("runs where the host disables another guard", () => {
			expect(run(guard, ["guard-none.sh"]).ran).toBe(true);
		});

		it("runs where the config declares a contract this core does not read", () => {
			expect(run(guard, [disabledName(guard)], CONTRACT + 1).ran).toBe(true);
		});
	});
});
