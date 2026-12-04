// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	buildCommitLedgerOf,
	ownRange,
	runSeeing,
	withOwnRange,
} from "./lib/run-vitest-own-work-testkit.ts";
import {
	declaringCommands,
	isolateEach,
	repo,
} from "./lib/run-vitest-testkit.ts";
import { readLaunch } from "./lib/suite-handoff.js";

isolateEach();

describe("`--isolated`, which runs against a frozen tree (mantahostels#2169)", () => {
	describe("own work only: a run leaves a neighbour's commits to its own certificate (#1216)", () => {
		it("leaves an explicit `--changed <ref>` unnarrowed, the route for taking a neighbour's commit on", async () => {
			const { dir, r } = withOwnRange("plain");
			const run = await runSeeing(dir, ["--changed", r.base], {
				sessionId: "me",
				commitLedger: buildCommitLedgerOf({ me: [r.mine], them: [r.theirs] }),
			});
			expect(run.args).toContain("theirs.test.js");
			expect(readLaunch(run.env).changedPaths).toContain("theirs.js");
		});

		it("counts the neighbour commits an explicit `--changed <ref>` takes on, and names the own-work run (#2182)", async () => {
			const dir = declaringCommands(repo(), { test: "npm run test" });
			const r = ownRange(dir);
			const run = await runSeeing(dir, ["--changed", r.base], {
				sessionId: "me",
				commitLedger: buildCommitLedgerOf({ me: [r.mine], them: [r.theirs] }),
			});
			expect(run.code).toBe(0);
			expect(run.out).toContain(
				`NEIGHBOURS' COMMITS TAKEN ON — \`--changed ${r.base}\` takes on 1 neighbour commit(s) in its range`,
			);
			expect(run.out).toContain(r.theirs.slice(0, 12));
			expect(run.out).toContain("run `npm run test` (#2182)");
		});

		it("says nothing of neighbours where the range holds none of theirs", async () => {
			const { dir, r } = withOwnRange("plain");
			const run = await runSeeing(dir, ["--changed", r.base], {
				sessionId: "me",
				commitLedger: buildCommitLedgerOf({ me: [r.mine] }),
			});
			expect(run.out).not.toContain("NEIGHBOURS' COMMITS");
		});
	});
});
