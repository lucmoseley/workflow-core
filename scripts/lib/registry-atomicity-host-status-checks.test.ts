// @vitest-environment node

import fs from "node:fs";
import { describe, expect, it } from "vitest";
import {
	add,
	adopter,
	atomicityPerCase,
	commit,
	edit,
	git,
	HOST_NO_CALLER_LINE,
	looseObject,
	readFaultReasons,
	repo,
	run,
} from "./registry-atomicity-testkit.ts";

atomicityPerCase();

describe("a repo judged against its host registries (#1456)", () => {
	describe("a host checker a `statusChecks` row runs, as check-registrations.js counts it (#6055)", () => {
		const config = (statusChecks: string[][]) =>
			`${JSON.stringify({ statusChecks }, null, "\t")}\n`;
		const landing =
			"scripts/check-new.js scripts/check-new.test.ts .claude/workflow-core.json";

		it("allows a checker landing with its test and a row naming it, and refuses it without the row, naming the row as a way out", () => {
			adopter();
			add("scripts/check-new.js", "// new\n");
			add("scripts/check-new.test.ts", "// covered\n");
			add(".claude/workflow-core.json", config([]));
			const bare = run(commit(landing));
			expect(bare.denied).toBe(true);
			expect(bare.reason).toContain(HOST_NO_CALLER_LINE);
			expect(bare.reason).toContain(
				"the hook, workflow or script that calls it, or a `statusChecks` row in .claude/workflow-core.json naming it,",
			);
			edit(
				".claude/workflow-core.json",
				config([["new", "./scripts/check-new.js", "--warn"]]),
			);
			expect(run(commit(landing)).denied).toBe(false);
		});

		it("takes the row from the config HEAD carries when the commit leaves it alone", () => {
			adopter();
			add(
				".claude/workflow-core.json",
				config([["new", "scripts/check-new.js"]]),
			);
			git(repo, "add", "--", ".claude/workflow-core.json");
			git(repo, "commit", "-qm", "row first");
			add("scripts/check-new.js", "// new\n");
			add("scripts/check-new.test.ts", "// covered\n");
			expect(
				run(commit("scripts/check-new.js scripts/check-new.test.ts")).denied,
			).toBe(false);
		});

		it("does not count a row under a core row's name, which status-report.js drops", () => {
			adopter();
			add("scripts/check-new.js", "// new\n");
			add("scripts/check-new.test.ts", "// covered\n");
			add(
				".claude/workflow-core.json",
				config([["guard-errors", "scripts/check-new.js"]]),
			);
			const v = run(commit(landing));
			expect(v.denied).toBe(true);
			expect(v.reason).toContain("no caller");
		});

		it("does not count a row whose script sits outside scripts/", () => {
			adopter();
			add("scripts/check-new.js", "// new\n");
			add("scripts/check-new.test.ts", "// covered\n");
			add(
				".claude/workflow-core.json",
				config([["new", "tools/check-new.js"]]),
			);
			expect(run(commit(landing)).denied).toBe(true);
		});

		it("allows the commit where the config it leaves cannot be parsed, and records that it did", () => {
			adopter();
			add("scripts/check-new.js", "// new\n");
			add("scripts/check-new.test.ts", "// covered\n");
			add(".claude/workflow-core.json", "{ not json\n");
			expect(run(commit(landing)).denied).toBe(false);
			expect(readFaultReasons()).toEqual([
				expect.stringContaining(
					"could not read the statusChecks rows of the .claude/workflow-core.json this commit leaves",
				),
			]);
		});

		it("allows the commit where HEAD's copy of the config cannot be read, and records that it did", () => {
			adopter();
			add(".claude/workflow-core.json", config([]));
			git(repo, "add", "--", ".claude/workflow-core.json");
			git(repo, "commit", "-qm", "config");
			fs.writeFileSync(
				looseObject("HEAD:.claude/workflow-core.json"),
				"not a git object",
			);
			add("scripts/check-new.js", "// new\n");
			add("scripts/check-new.test.ts", "// covered\n");
			expect(
				run(commit("scripts/check-new.js scripts/check-new.test.ts")).denied,
			).toBe(false);
			expect(readFaultReasons()).toContain(
				`could not read the .claude/workflow-core.json this commit leaves in ${repo} — every new checker was treated as run by a \`statusChecks\` row and the commit allowed unchecked`,
			);
		});

		it.each([
			["staged with the row, the worktree without", true],
			["staged without the row, the worktree with", false],
		])("reads the index's config on a bare commit: %s", (_, stagedRow) => {
			adopter();
			add("scripts/check-new.js", "// new\n");
			add("scripts/check-new.test.ts", "// covered\n");
			const row = config([["new", "scripts/check-new.js"]]);
			add(".claude/workflow-core.json", stagedRow ? row : config([]));
			git(repo, "add", "--", "scripts", ".claude/workflow-core.json");
			edit(".claude/workflow-core.json", stagedRow ? config([]) : row);
			expect(run('git commit -m "x"').denied).toBe(!stagedRow);
		});
	});
});
