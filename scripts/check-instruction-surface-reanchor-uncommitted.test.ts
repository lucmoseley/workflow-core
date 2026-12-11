// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	BASELINE,
	commitGuard,
	dir,
	expectUncommittedRefused,
	git,
	gitRepoFixture,
	LIB_CORE,
	reword,
	run,
	skillIn,
	startFrom,
	surfaceDirFixture,
	TAKES_LABEL,
	TwoOnly,
	write,
} from "./lib/check-instruction-surface-testkit.ts";
import { writeIn } from "./lib/repo-tree-testkit.ts";

surfaceDirFixture();

describe("reading git rather than the working tree", () => {
	const { anchoredRepo, anchoredLibCoreRepo } = gitRepoFixture();

	describe("a re-anchor before the change it measures commits (#7348)", () => {
		it.each([
			["unstaged", false],
			["staged", true],
		])(
			"refuses with a named guard's edit %s, then anchors the committed tree once it commits",
			(_how, stage) => {
				startFrom(anchoredRepo);
				reword("reworded");
				if (stage) git("add", "scripts/guard-two.sh");
				expectUncommittedRefused(TwoOnly, "scripts/guard-two.sh");
				expectUncommittedRefused([], "scripts/guard-two.sh");

				commitGuard("reword");
				expect(run("--rebaseline", "--no-claim", ...TwoOnly).status).toBe(0);
				git("commit", "-q", "-m", "re-anchor", "--", BASELINE);
				expect(run().out).not.toMatch(/GUARD-CHANGED/);
			},
		);

		it("refuses on an uncommitted lib a named core reaches", () => {
			startFrom(anchoredLibCoreRepo);
			write(
				TAKES_LABEL,
				'module.exports = { TRIED_WAY: "Say what you tried." };\n',
			);
			expectUncommittedRefused(["--only", LIB_CORE], TAKES_LABEL);
		});

		it("refuses on an uncommitted pool file the re-anchor sizes", () => {
			startFrom(anchoredRepo);
			write("CLAUDE.md", "# reworded\n");
			expectUncommittedRefused(["--only", "CLAUDE.md"], "CLAUDE.md");
		});

		it("refuses on a staged rename of a named guard, naming its old path", () => {
			startFrom(anchoredRepo);
			git("mv", "scripts/guard-two.sh", "scripts/guard-moved.sh");
			expectUncommittedRefused(TwoOnly, "scripts/guard-two.sh");
		});

		it("refuses on an untracked skill the skills count would miss at HEAD", () => {
			startFrom(anchoredRepo);
			skillIn(dir, "gamma");
			expectUncommittedRefused(
				["--only", "skills"],
				".claude/skills/gamma/SKILL.md",
			);
		});

		it("re-anchors a named row whose inputs are committed, whatever else is dirty", () => {
			startFrom(anchoredRepo);
			writeIn(dir, "scripts/guard-one.sh", "#!/bin/sh\necho one, reworded\n");
			const r = run("--rebaseline", "--no-claim", ...TwoOnly);
			expect(r.status).toBe(0);
			expect(r.out).toMatch(/re-anchored/);
		});

		it("--at HEAD anchors HEAD as it stands, dirt and all", () => {
			startFrom(anchoredRepo);
			reword("reworded");
			const r = run("--rebaseline", "--no-claim", "--at", "HEAD", ...TwoOnly);
			expect(r.status).toBe(0);
			expect(r.out).toMatch(/re-anchored/);
		});
	});
});
