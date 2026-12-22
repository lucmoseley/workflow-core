// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	anchorPayloads,
	commit,
	gitRepoFixture,
	LIB_CORE,
	run,
	runHung,
	startFrom,
	TRIED_PAYLOADS,
	WORDS,
	write,
} from "./lib/check-instruction-surface-testkit.ts";

describe("reading git rather than the working tree", () => {
	const { baselinedRepo, anchoredRepo, libCoreRepo } = gitRepoFixture();

	describe("--touched-by, the post-commit notice (#1810)", () => {
		it("is BROKEN beside --rebaseline", () => {
			startFrom(anchoredRepo);
			const r = run("--rebaseline", "--no-claim", "--touched-by", "HEAD");
			expect(r.status).toBe(2);
			expect(r.out).toMatch(/--touched-by and --rebaseline are separate modes/);
		});

		it("is BROKEN past its ceiling on a hung `diff-tree`, before any row is found (#2210)", () => {
			startFrom(anchoredRepo);
			write("scripts/guard-two.sh", "#!/bin/sh\necho reworded\n");
			commit("reword");
			const r = runHung(["diff-tree"]);
			expect(r.status).toBe(2);
			expect(r.out).toContain(
				"--touched-by passed its 1.5s ceiling waiting on git diff-tree",
			);
		});

		it("reports a guard whose digest moved when the ceiling passes after the rows were classified (#2210, #7886)", () => {
			startFrom(libCoreRepo);
			anchorPayloads(TRIED_PAYLOADS);
			write("scripts/guard-one.sh", "#!/bin/sh\necho rule one, reworded\n");
			write(WORDS, '{ "word": "two" }\n');
			commit("reword a guard and change the data");
			const r = runHung(["cat-file", "--batch-check"]);
			expect(r.status).toBe(0);
			expect(r.out).toContain(
				"--touched-by passed its 1.5s ceiling waiting on git cat-file --batch-check, and killed it",
			);
			expect(r.out).toMatch(/GUARD-CHANGED\s+scripts\/guard-one\.sh/);
			expect(r.out).toContain(
				`GUARD-OUTPUT-UNREPLAYED  ${LIB_CORE}'s payloads did not replay before the ceiling`,
			);
			expect(r.out).not.toContain("GUARD-UNCLASSIFIED");
			expect(r.out).not.toContain("REACH-READS-UNCHECKED");
		});

		it("is BROKEN on a revision git cannot resolve", () => {
			startFrom(baselinedRepo);
			const r = run("--touched-by", "no-such-rev");
			expect(r.status).toBe(2);
			expect(r.out).toMatch(/git cannot list what no-such-rev changed/);
		});
	});
});
