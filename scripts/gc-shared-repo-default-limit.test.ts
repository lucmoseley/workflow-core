// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
	git,
	looseCount,
	repoWithUnreachableBlobs,
	runScript,
	SLOW_CASE_MS,
	WARNING,
} from "./lib/gc-shared-repo-testkit.ts";

// https://git-scm.com/docs/git-config#Documentation/git-config.txt-gcauto
const GC_AUTO_DEFAULT = 6700;

describe("the shared repo's gc step (#5938, #7267)", () => {
	it(
		"brings young unreachable loose objects under gc.auto, so its gc prints the warning plain gc --auto prints no more, deleting none",
		() => {
			const { repo, ids } = repoWithUnreachableBlobs(10_000);
			expect(git(repo, ["gc", "--auto"]).stderr).toContain(WARNING);
			const run = runScript(repo);
			expect(run.status).toBe(0);
			expect(run.stderr).not.toContain(WARNING);
			expect(looseCount(repo)).toBeLessThan(GC_AUTO_DEFAULT);
			const checked = git(repo, ["cat-file", "--batch-check"], ids.join("\n"));
			expect(checked.stdout).not.toMatch(/ missing$/m);
		},
		SLOW_CASE_MS,
	);
});
