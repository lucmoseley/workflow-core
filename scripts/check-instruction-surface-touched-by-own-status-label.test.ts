// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	anchoredRepos,
	RULE,
} from "./lib/check-instruction-surface-own-testkit.ts";
import {
	commit,
	LIB_CORE,
	labelTakes,
	NEW_TRIED_OUTPUT,
	run,
	SILENT_TRIED_OUTPUT,
	startFrom,
	write,
} from "./lib/check-instruction-surface-testkit.ts";

describe("the plain status run's label on a row stale at HEAD (#8179)", () => {
	const { ownRepo, triedRepo } = anchoredRepos();
	const stale = (expr: string) => {
		startFrom(triedRepo);
		labelTakes(expr);
		commit("change the lib");
	};
	const taggedLine = (tag: string, out: string) =>
		out.split("\n").find((l) => l.trim().startsWith(`${tag}  ${LIB_CORE} `));
	const changedLine = (out: string) => taggedLine("GUARD-CHANGED", out);

	it.each([[[]], [["--warn"]]])(
		"tags a row only reworded on main as the lander's to re-anchor, with nothing owed (%j)",
		(args: string[]) => {
			stale(NEW_TRIED_OUTPUT);
			const { out } = run(...args);
			expect(changedLine(out)).toBeUndefined();
			const line = taggedLine("GUARD-CHANGED-REANCHORS", out);
			expect(line).toContain(
				" — reworded: the lander re-anchors it at the next landing, and nothing is owed.",
			);
			expect(line).not.toContain("owed: ");
		},
	);

	it.each([[[]], [["--warn"]]])(
		"labels a row whose outcome moved on main owed, naming the move and the re-anchor (%j)",
		(args: string[]) => {
			stale(SILENT_TRIED_OUTPUT);
			const line = changedLine(run(...args).out);
			expect(line).toContain(
				` — owed: the ticket whose commits moved it re-measures it, then runs  node scripts/check-instruction-surface.js --rebaseline --only ${LIB_CORE}; on main, no later session owes it, and it is a findings-log sighting under scripts/instruction-surface-anchors.json check-instruction-surface bookkeeping (outcome-moved: tried from exit 0, stdout to exit 0, no stdout).`,
			);
			expect(line).not.toContain("nothing is owed");
		},
	);

	it("labels a row whose own code moved its output on main owed as own-moved", () => {
		startFrom(ownRepo);
		write(RULE, "Rule one, reworded.\n");
		commit("reword the rule");
		const line = changedLine(run().out);
		expect(line).toMatch(
			/ — owed: the ticket whose commits moved it re-measures it, then runs {2}node scripts\/check-instruction-surface\.js --rebaseline --only scripts\/lib\/issue-create-label\.js; on main, no later session owes it, and it is a findings-log sighting under scripts\/instruction-surface-anchors\.json check-instruction-surface bookkeeping \(own-moved: own still exit 0, stdout, its wording moved\)\./,
		);
	});
});
