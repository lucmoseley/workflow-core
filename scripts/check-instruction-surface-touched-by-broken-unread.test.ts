// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	anchorPayloads,
	commit,
	gitRepoFixture,
	runHung,
	startFrom,
	TRIED_PAYLOADS,
	WORDS,
	write,
} from "./lib/check-instruction-surface-testkit.ts";

describe("reading git rather than the working tree", () => {
	const { anchoredRepo, libCoreRepo } = gitRepoFixture();

	describe("--touched-by, the post-commit notice (#1810)", () => {
		it.each([
			["cat-file", "git cat-file --batch of scripts/guard-two.sh"],
			["ls-tree", "git ls-tree HEAD"],
		])(
			"names a reached row unclassified when its ceiling passes on a hung `%s`, naming the git read it killed (#2210, #3167, #7886)",
			(word, read) => {
				startFrom(anchoredRepo);
				write("scripts/guard-two.sh", "#!/bin/sh\necho reworded\n");
				commit("reword");
				const r = runHung([word]);
				expect(r.status).toBe(0);
				expect(r.out).toContain(
					`--touched-by passed its 1.5s ceiling waiting on ${read}, and killed it`,
				);
				expect(r.out).not.toContain("nothing it found is reported");
				expect(r.out).toContain(
					"GUARD-UNCLASSIFIED  scripts/guard-two.sh was reached, but the ceiling passed before its digest was read",
				);
			},
		);

		it("says the reach reads went unchecked when the ceiling passes after the reader index was built (#7886)", () => {
			startFrom(libCoreRepo);
			anchorPayloads(TRIED_PAYLOADS);
			write(WORDS, '{ "word": "two" }\n');
			commit("change the data");
			const r = runHung(["HEAD^^{commit}"]);
			expect(r.status).toBe(0);
			expect(r.out).toContain(
				"--touched-by passed its 1.5s ceiling waiting on git rev-parse HEAD^, and killed it",
			);
			expect(r.out).toContain(
				"REACH-READS-UNCHECKED  the ceiling passed before the census's reach reads were listed",
			);
		});
	});
});
