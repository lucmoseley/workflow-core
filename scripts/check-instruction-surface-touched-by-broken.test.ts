// @vitest-environment node

import fs from "node:fs";
import { describe, expect, it } from "vitest";
import {
	anchorPayloads,
	commit,
	dir,
	gitRepoFixture,
	LIB_CORE,
	run,
	SCRIPT,
	startFrom,
	TRIED_PAYLOADS,
	WORDS,
	write,
} from "./lib/check-instruction-surface-testkit.ts";
import { writeFaultyGit } from "./lib/git-fault-fake.ts";
import { runInProcess } from "./lib/run-in-process.js";

describe("reading git rather than the working tree", () => {
	const { baselinedRepo, anchoredRepo, libCoreRepo } = gitRepoFixture();

	describe("--touched-by, the post-commit notice (#1810)", () => {
		it("is BROKEN beside --rebaseline", () => {
			startFrom(anchoredRepo);
			const r = run("--rebaseline", "--no-claim", "--touched-by", "HEAD");
			expect(r.status).toBe(2);
			expect(r.out).toMatch(/--touched-by and --rebaseline are separate modes/);
		});

		const runHung = (words: string[]) => {
			const hung = writeFaultyGit({ words }, { sleep: 30 });
			try {
				const r = runInProcess(
					SCRIPT,
					["--root", dir, "--touched-by", "HEAD"],
					{
						env: {
							...process.env,
							GITHUB_ACTIONS: "",
							WFC_GIT: hung.git,
							WFC_TOUCHED_BY_CEILING_MS: "1500",
							WFC_STEP_MS: "1",
						},
					},
				);
				return { status: r.status, out: `${r.stdout}${r.stderr}` };
			} finally {
				fs.rmSync(hung.dir, { recursive: true, force: true });
			}
		};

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

		it("is BROKEN on a revision git cannot resolve", () => {
			startFrom(baselinedRepo);
			const r = run("--touched-by", "no-such-rev");
			expect(r.status).toBe(2);
			expect(r.out).toMatch(/git cannot list what no-such-rev changed/);
		});
	});
});
