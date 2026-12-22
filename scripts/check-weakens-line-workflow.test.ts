// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	commit,
	dir,
	expectRefused,
	LINT,
	SUITE,
	seed,
	step,
	weakensLineSandbox,
	workflow,
	write,
} from "./lib/weakens-line-testkit.ts";

// code-edges loads: ../docs/agents/rules/weakens-line.txt

weakensLineSandbox();

describe("check-weakens-line (#2235)", () => {
	it.each<{ case: string; after: string[]; name: string }>([
		{
			case: "a check script's step removed",
			after: [SUITE],
			name: "check-foo.js",
		},
		{
			case: "a check script's step commented out",
			after: [
				LINT.split("\n")
					.map((l) => `#${l}`)
					.join("\n"),
				SUITE,
			],
			name: "check-foo.js",
		},
		{
			case: "the test command's step removed",
			after: [LINT],
			name: "npm run test",
		},
	])(
		"refuses $case from a workflow until a Weakens: line names it",
		({ after, name }) => {
			write(".github/workflows/ci.yml", workflow(LINT, SUITE));
			seed();
			write(".github/workflows/ci.yml", workflow(...after));
			expectRefused(commit("trim ci"), name);
			expect(commit(`trim ci\n\nWeakens: ${name} — flaky, #1\n`).status).toBe(
				0,
			);
		},
	);

	it("passes a workflow whose gate steps are reordered and renamed, every command still run", () => {
		write(".github/workflows/ci.yml", workflow(LINT, SUITE));
		seed();
		write(
			".github/workflows/ci.yml",
			workflow(SUITE, step("Lint the scripts", "node scripts/check-foo.js")),
		);
		expect(commit("reorder ci").status).toBe(0);
	});

	it("passes a check script's step renamed from .js to .mts, and refuses the renamed step's removal (#6288)", () => {
		write(".github/workflows/ci.yml", workflow(LINT, SUITE));
		seed();
		const renamed = step("Lint", "node scripts/check-foo.mts");
		write(".github/workflows/ci.yml", workflow(renamed, SUITE));
		expect(commit("rename check-foo to .mts").status).toBe(0);
		write(".github/workflows/ci.yml", workflow(SUITE));
		expectRefused(commit("trim ci"), "check-foo.mts");
	});

	it("names the spelling dropped when a .js and a .mts step share a checker (#6288)", () => {
		const mts = step("Lint mts", "node scripts/check-foo.mts");
		write(".github/workflows/ci.yml", workflow(LINT, mts));
		seed();
		write(".github/workflows/ci.yml", workflow(LINT));
		expectRefused(commit("trim ci"), "check-foo.mts");
	});

	it("refuses a deleted workflow, naming every gate command it ran", () => {
		write(".github/workflows/ci.yml", workflow(LINT, SUITE));
		seed();
		fs.rmSync(path.join(dir, ".github/workflows/ci.yml"));
		expectRefused(commit("drop ci"), "check-foo.js", "npm run test");
	});
});
