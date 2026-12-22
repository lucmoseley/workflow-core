// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	CONFIG,
	commit,
	config,
	expectRefused,
	LINT,
	seed,
	step,
	weakensLineSandbox,
	workflow,
	write,
} from "./lib/weakens-line-testkit.ts";

// code-edges loads: ../docs/agents/rules/weakens-line.txt

weakensLineSandbox();

describe("check-weakens-line (#2235)", () => {
	it.each<{ case: string; before: object; after: object; name: string }>([
		{
			case: "a disabled entry added",
			before: { modules: ["site"] },
			after: { modules: ["site"], disabled: ["guard-x.sh"] },
			name: "guard-x.sh",
		},
		{
			case: "a module dropped",
			before: { modules: ["site", "roadmap"] },
			after: { modules: ["roadmap"] },
			name: "site",
		},
	])(
		"refuses $case from the config until a Weakens: line names it",
		({ before, after, name }) => {
			write(CONFIG, config(before));
			seed();
			write(CONFIG, config(after));
			expectRefused(commit("turn it off"), name);
			expect(
				commit(`turn it off\n\nWeakens: ${name} — breaks #1\n`).status,
			).toBe(0);
		},
	);

	it("refuses mantahostels 59c506122's shape: a new config disabling a guard and a CI check dropped, its prose naming no Weakens: line (#2203)", () => {
		write(
			".github/workflows/ci.yml",
			workflow(
				LINT,
				step("Snapshots", "node scripts/check-snapshot-restatements.js"),
			),
		);
		seed();
		write(".github/workflows/ci.yml", workflow(LINT));
		write(
			CONFIG,
			config({ modules: ["roadmap"], disabled: ["guard-vitest-wrapper.sh"] }),
		);
		const r = commit(
			"Run the agent workflow from the pinned release\n\nDeclined core guard: guard-vitest-wrapper.sh, in .claude/workflow-core.json's `disabled` — it would refuse each one.\n",
		);
		expectRefused(
			r,
			"guard-vitest-wrapper.sh",
			"check-snapshot-restatements.js",
		);
	});

	it("passes where one Weakens: line of two names one weakening and the other names the rest", () => {
		write(CONFIG, config({ modules: ["site", "roadmap"] }));
		seed();
		write(CONFIG, config({ modules: [], disabled: ["guard-x.sh"] }));
		const r = commit(
			"off\n\nWeakens: guard-x.sh — #1\nWeakens: site and roadmap — #2\n",
		);
		expect(r.status).toBe(0);
	});
});
