// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	commit,
	git,
	gitRepoFixture,
	run,
	startFrom,
	write,
	writeBaseline,
} from "./lib/check-instruction-surface-testkit.ts";

describe("reading git rather than the working tree", () => {
	const { baselinedRepo, anchoredRepo } = gitRepoFixture();

	describe("--touched-by, the post-commit notice (#1810)", () => {
		it("names a measured guard the commit changed, and the row to re-anchor", () => {
			startFrom(anchoredRepo);
			write("scripts/guard-two.sh", "#!/bin/sh\necho reworded\n");
			commit("reword");
			const r = run("--touched-by", "HEAD");
			expect(r.status).toBe(0);
			expect(r.out).toMatch(/GUARD-CHANGED\s+scripts\/guard-two\.sh/);
			expect(r.out).toMatch(/too late/);
			expect(r.out).toContain("--rebaseline --only scripts/guard-two.sh");
			expect(r.out).toContain("one aimed at what you changed");
			expect(r.out).not.toMatch(/guard-one\.sh/);
		});

		it("owes nothing for a guard a merge brought in from its second parent (#6345, #8253)", () => {
			startFrom(anchoredRepo);
			git("checkout", "-qb", "side");
			write("scripts/guard-two.sh", "#!/bin/sh\necho reworded\n");
			commit("reword");
			git("checkout", "-q", "-");
			write("docs/note.md", "unrelated\n");
			commit("unrelated");
			git("merge", "--no-ff", "-q", "-m", "merge side", "side");
			const r = run("--touched-by", "HEAD");
			expect(r.status).toBe(0);
			expect(r.out).toMatch(/^OK: HEAD owes no census row a re-measure/m);
			expect(r.out).toMatch(
				/already stale on the branch it merged into, or moved on a parent it merged[^\n]*\n {2}scripts\/guard-two\.sh \(anchored/,
			);
			expect(r.out).not.toMatch(/GUARD-CHANGED|--rebaseline --only/);
		});

		it("owes every change since the anchor where the row was stale before a plain commit", () => {
			startFrom(anchoredRepo);
			write("scripts/guard-two.sh", "#!/bin/sh\necho a neighbour's reword\n");
			commit("neighbour");
			write("scripts/guard-two.sh", "#!/bin/sh\necho reworded again\n");
			commit("reword");
			const r = run("--touched-by", "HEAD");
			expect(r.status).toBe(0);
			expect(r.out).toMatch(/GUARD-CHANGED\s+scripts\/guard-two\.sh/);
			expect(r.out).toContain(
				"every change since its row was anchored, which was already stale before this commit",
			);
		});

		it("owes nothing for a row a merge found already stale on its first parent (#8253)", () => {
			startFrom(anchoredRepo);
			write("scripts/guard-two.sh", "#!/bin/sh\necho reworded on the branch\n");
			commit("reword");
			git("checkout", "-qb", "side", "HEAD~1");
			write("docs/note.md", "unrelated\n");
			commit("unrelated");
			git("checkout", "-q", "-");
			git("merge", "--no-ff", "-q", "-m", "merge side", "side");
			write("scripts/guard-two.sh", "#!/bin/sh\necho reworded again\n");
			git("add", "-A");
			git("commit", "-q", "--amend", "--no-edit");
			const r = run("--touched-by", "HEAD");
			expect(r.status).toBe(0);
			expect(r.out).toMatch(/^OK: HEAD owes no census row a re-measure/m);
			expect(r.out).toContain("already stale on the branch it merged into");
			expect(r.out).not.toMatch(/GUARD-CHANGED|--rebaseline --only/);
		});

		it("says nothing of a guard another commit left stale", () => {
			startFrom(anchoredRepo);
			write("scripts/guard-two.sh", "#!/bin/sh\necho reworded\n");
			commit("reword");
			write("CLAUDE.md", "x".repeat(5000));
			commit("unrelated");
			const r = run("--touched-by", "HEAD");
			expect(r.out).toMatch(/^OK: /m);
			expect(r.out).not.toMatch(/GUARD-CHANGED/);
		});

		it("says nothing where the commit left a guard's bytes as anchored", () => {
			startFrom(baselinedRepo);
			write("scripts/guard-two.sh", "#!/bin/sh\necho reworded\n");
			commit("reword");
			run("--rebaseline", "--no-claim", "--only", "scripts/guard-two.sh");
			commit("re-anchor");
			expect(run("--touched-by", "HEAD~1").out).toMatch(/^OK: /m);
		});

		it("names a measured guard whose rule file the commit reworded, and through which file (#1914)", () => {
			write("scripts/guard-two.sh", '#!/bin/sh\necho "$(rule_text two)"\n');
			write("docs/agents/rules/two.txt", "Rule two.\n");
			commit("the guard and its rule");
			writeBaseline();
			commit("anchor");
			write("docs/agents/rules/two.txt", "Rule two, reworded.\n");
			commit("reword the rule");
			const r = run("--touched-by", "HEAD");
			expect(r.status).toBe(0);
			expect(r.out).toMatch(/GUARD-CHANGED\s+scripts\/guard-two\.sh/);
			expect(r.out).toContain(
				"scripts/guard-two.sh (through docs/agents/rules/two.txt)",
			);
			expect(r.out).toContain("--rebaseline --only scripts/guard-two.sh");
			expect(r.out).not.toMatch(/guard-one\.sh/);
		});

		it("names a guard a root commit changed, reading no parent from disk (#5955)", () => {
			startFrom(anchoredRepo);
			git("checkout", "-q", "--orphan", "fresh");
			write("scripts/guard-two.sh", "#!/bin/sh\necho reworded\n");
			commit("a root commit");
			const r = run("--touched-by", "HEAD");
			expect(r.out).toMatch(/GUARD-CHANGED\s+scripts\/guard-two\.sh/);
		});

		it("says nothing where the commit reworded a rule file no measured guard prints (#1914)", () => {
			write("docs/agents/rules/other.txt", "Another rule.\n");
			writeBaseline();
			commit("anchor");
			write("docs/agents/rules/other.txt", "Another rule, reworded.\n");
			commit("reword the rule");
			expect(run("--touched-by", "HEAD").out).toMatch(/^OK: /m);
		});

		it("names a measured guard the commit deleted", () => {
			startFrom(anchoredRepo);
			git("rm", "-q", "scripts/guard-one.sh");
			git("commit", "-q", "-m", "retire");
			const r = run("--touched-by", "HEAD");
			expect(r.status).toBe(0);
			expect(r.out).toMatch(/GUARD-GONE\s+scripts\/guard-one\.sh/);
			expect(r.out).toContain(
				"scripts/guard-one.sh is gone: drop its row with  node scripts/check-instruction-surface.js --rebaseline --only scripts/guard-one.sh",
			);
			expect(r.out).not.toContain("feed it its payload");
		});
	});
});
