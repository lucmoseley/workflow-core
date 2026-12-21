// @vitest-environment node

import { describe, it } from "vitest";
import {
	anchoredRepos,
	buildCoreSaying,
	expectNothingOwed,
	expectOwed,
	SAID,
} from "./lib/check-instruction-surface-own-testkit.ts";
import {
	commit,
	LIB_CORE,
	labelTakes,
	NEW_TRIED_OUTPUT,
	startFrom,
	write,
} from "./lib/check-instruction-surface-testkit.ts";

describe("--touched-by on a plain commit to a row whose own code had moved (#8297)", () => {
	const { ownRepo } = anchoredRepos();

	it("owes nothing where the guard's own code had moved before the commit and it only reworded a library", () => {
		startFrom(ownRepo);
		write(LIB_CORE, buildCoreSaying(`"Now: " + ${SAID}`));
		commit("neighbour rewords the guard's own code");
		labelTakes(NEW_TRIED_OUTPUT);
		commit("reword the lib");
		expectNothingOwed();
	});

	it("owes a row whose own code the commit moved again (pair: owes nothing where the guard's own code had moved)", () => {
		startFrom(ownRepo);
		write(LIB_CORE, buildCoreSaying(`"Now: " + ${SAID}`));
		commit("neighbour rewords the guard's own code");
		write(LIB_CORE, buildCoreSaying(`"Then: " + ${SAID}`));
		commit("reword it again");
		expectOwed();
	});
});
