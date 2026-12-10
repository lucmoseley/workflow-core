// @vitest-environment node

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	buildHookedRepo,
	heard,
	MOVED,
	MOVED_FILES,
	ONE_RUN_MS,
	SETTLE_MS,
} from "./lib/after-commit-testkit.ts";
import { waitUntil } from "./lib/wait-for.ts";

describe("the after-commit run in the repo its own code lives in (#6289)", () => {
	it.each(["committing", "sibling"] as const)(
		"runs every row on the committed tree's code when the %s worktree it runs from moves mid-run",
		async (selfHosted) => {
			const repo = buildHookedRepo({ selfHosted });
			repo.git("checkout", "-q", "-b", "moved");
			for (const rel of MOVED_FILES)
				fs.writeFileSync(path.join(repo.root, rel), MOVED);
			repo.git(
				"-c",
				"core.hooksPath=/dev/null",
				"commit",
				"-q",
				"-a",
				"-m",
				"moved",
			);
			repo.git("checkout", "-q", "-");

			const r = repo.commit();
			await repo.started(r.sha);
			const moved = spawnSync(
				"git",
				["-C", repo.plugin, "checkout", "-q", "--detach", "moved"],
				{ encoding: "utf8" },
			);
			expect(moved.status).toBe(0);
			repo.open();

			let said = await heard(repo.bash, "stub faults ran");
			await waitUntil(
				"the run record to clear",
				() => expect(repo.readRun()).toBeNull(),
				{ timeoutMs: SETTLE_MS },
			);
			said += repo.bash();
			expect(said).toContain(`After-commit report on ${r.sha.slice(0, 9)}:`);
			expect(said).not.toContain("threw");
			expect(said).not.toContain("did not run");
			expect(said).not.toContain("the moved tree's code ran");
		},
		ONE_RUN_MS,
	);

	it(
		"keeps the plugin's own code where the plugin sits untracked inside the committing repo",
		async () => {
			const repo = buildHookedRepo({ selfHosted: "nested" });

			const r = repo.commit();
			await repo.started(r.sha);
			repo.open();

			let said = await heard(repo.bash, "stub faults ran");
			await waitUntil(
				"the run record to clear",
				() => expect(repo.readRun()).toBeNull(),
				{ timeoutMs: SETTLE_MS },
			);
			said += repo.bash();
			expect(said).not.toContain("threw");
			expect(said).not.toContain("did not run");
		},
		ONE_RUN_MS,
	);
});
