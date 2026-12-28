// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	newRepoSuite,
	RUN_TIMEOUT_MS,
	sandbox,
	statusOf,
} from "./new-repo-testkit.ts";

newRepoSuite();

describe("new-repo.js filling CLAUDE.md's Project section", () => {
	it.each(["tides — A tide-table", "A tide-table"])(
		"writes the repo's name once where the one-liner opens '%s' (#8650)",
		(opening) => {
			const s = sandbox({ hooks: false });
			fs.writeFileSync(
				path.join(s.sb, "inputs/one-liner"),
				`${opening} app for surfers.\n`,
			);
			const r = s.run();
			expect(r.status, r.stdout).toBe(0);
			expect(statusOf(r.stdout, "project")).toBe("done");
			const claude = fs.readFileSync(path.join(s.clone, "CLAUDE.md"), "utf8");
			expect(
				claude.split("\n").filter((l) => l.includes("tide-table")),
			).toEqual([
				expect.stringMatching(
					/^tides — A tide-table app for surfers\. Founder/,
				),
				expect.stringContaining("State: pre-launch"),
			]);
		},
		2 * RUN_TIMEOUT_MS,
	);
});
