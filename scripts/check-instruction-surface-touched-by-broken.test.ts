// @vitest-environment node

import fs from "node:fs";
import { describe, expect, it } from "vitest";
import {
	commitIn,
	dir,
	gitRepoFixture,
	run,
	SCRIPT,
	startFrom,
	surfaceDirFixture,
	write,
} from "./lib/check-instruction-surface-testkit.ts";
import { writeFaultyGit } from "./lib/git-fault-fake.ts";
import { runInProcess } from "./lib/run-in-process.js";

surfaceDirFixture();

describe("reading git rather than the working tree", () => {
	const { baselinedRepo, anchoredRepo } = gitRepoFixture();

	describe("--touched-by, the post-commit notice (#1810)", () => {
		const commit = (msg: string) => commitIn(dir, msg);

		it("is BROKEN beside --rebaseline", () => {
			startFrom(anchoredRepo);
			const r = run("--rebaseline", "--no-claim", "--touched-by", "HEAD");
			expect(r.status).toBe(2);
			expect(r.out).toMatch(/does not combine with --rebaseline/);
		});

		it.each([
			["cat-file", "git cat-file --batch of scripts/guard-two.sh"],
			["ls-tree", "git ls-tree HEAD"],
		])(
			"is BROKEN past its ceiling on a hung `%s`, naming the git read it killed (#2210, #3167)",
			(word, read) => {
				startFrom(anchoredRepo);
				write("scripts/guard-two.sh", "#!/bin/sh\necho reworded\n");
				commit("reword");
				const hung = writeFaultyGit({ words: [word] }, { sleep: 30 });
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
					expect(r.status).toBe(2);
					expect(`${r.stdout}${r.stderr}`).toContain(
						`--touched-by passed its 1.5s ceiling waiting on ${read}, and killed it`,
					);
				} finally {
					fs.rmSync(hung.dir, { recursive: true, force: true });
				}
			},
		);

		it("is BROKEN on a revision git cannot resolve", () => {
			startFrom(baselinedRepo);
			const r = run("--touched-by", "no-such-rev");
			expect(r.status).toBe(2);
			expect(r.out).toMatch(/git cannot list what no-such-rev changed/);
		});
	});
});
