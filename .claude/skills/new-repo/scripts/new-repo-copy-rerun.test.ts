// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	newRepoSuite,
	RUN_TIMEOUT_MS,
	readEndState,
	reported,
	SOURCE_IGNORE,
	sandbox,
	statusOf,
} from "./new-repo-testkit.ts";

newRepoSuite();

describe("new-repo.js copying a source repo", () => {
	it(
		"finds every step done on a second run",
		() => {
			const s = sandbox({ source: SOURCE_IGNORE, hooks: false });
			const r = s.run();
			expect(r.status, r.stdout).toBe(0);

			const again = s.resume();
			expect(again.status, again.stdout).toBe(0);
			for (const step of reported(true).filter((n) => n !== "init-adopter"))
				expect(statusOf(again.stdout, step), step).toBe("skipped");
			expect(again.stdout).toContain("  licence: MIT License\n");
			expect(s.readState().issues).toHaveLength(2);
			expect(readEndState(s).originRefs).toHaveLength(3);
		},
		2 * RUN_TIMEOUT_MS,
	);
});
