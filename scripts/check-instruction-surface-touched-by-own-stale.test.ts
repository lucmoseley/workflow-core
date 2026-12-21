// @vitest-environment node

import { describe, it } from "vitest";
import {
	anchoredRepos,
	expectNothingOwed,
	expectOwed,
} from "./lib/check-instruction-surface-own-testkit.ts";
import {
	commit,
	labelTakes,
	NEW_TRIED_OUTPUT,
	SILENT_TRIED_OUTPUT,
	startFrom,
} from "./lib/check-instruction-surface-testkit.ts";

describe("--touched-by on a plain commit to a row already stale (#8297)", () => {
	const { triedRepo } = anchoredRepos();
	const afterNeighbour = (expr: string) => {
		startFrom(triedRepo);
		labelTakes(expr);
		commit("neighbour");
	};

	it("owes nothing where the outcome had moved before the commit and it moved none further", () => {
		afterNeighbour(SILENT_TRIED_OUTPUT);
		labelTakes('"".trim()');
		commit("tidy the lib");
		expectNothingOwed();
	});

	it("owes the outcome move where the row was only reworded before the commit (pair: owes nothing where the outcome had moved)", () => {
		afterNeighbour(NEW_TRIED_OUTPUT);
		labelTakes(SILENT_TRIED_OUTPUT);
		commit("silence the lib");
		expectOwed();
	});

	it("owes a row the commit moved to a further outcome (pair: owes nothing where the outcome had moved)", () => {
		afterNeighbour(SILENT_TRIED_OUTPUT);
		labelTakes("process.exit(3)");
		commit("break the lib");
		expectOwed();
	});

	it("owes a row whose payload did not finish before the commit (pair: owes nothing where the outcome had moved)", () => {
		afterNeighbour('process.kill(process.pid, "SIGKILL")');
		labelTakes(SILENT_TRIED_OUTPUT);
		commit("silence the lib");
		expectOwed();
	});
});
