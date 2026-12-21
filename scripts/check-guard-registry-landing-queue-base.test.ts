// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	CLAIMS,
	gateClone,
	pushOnto,
	runPreCommit,
} from "./lib/guard-registry-landing-testkit.ts";
import {
	ANCHORS,
	buildOwnClaimsEnv,
	reviewIn,
} from "./lib/guard-registry-testkit.ts";

describe("scripts/landing-registry-gate.js refuses only the faults a queue push adds to main's tree (#3074)", () => {
	it("refuses an anchors write computed on base A and committed onto base B, which A's pre-commit passes, naming the row and the re-anchor command", () => {
		const { root, git, commit, read } = gateClone();
		const x = git("rev-parse", "HEAD");
		fs.writeFileSync(
			path.join(root, "scripts/lib/deny.sh"),
			"deny() { exit 0; }\n",
		);
		reviewIn(root, [], buildOwnClaimsEnv(root));
		git("add", "-A");
		expect(runPreCommit(root).code).toBe(0);
		const anchorsOnA = read(ANCHORS);
		git("reset", "-q", "--hard", x);
		commit({ "scripts/guard-amend.sh": "#!/bin/sh\nexit 1\n" }, "amend");
		reviewIn(root, ["scripts/guard-amend.sh"], CLAIMS);
		const tip = commit({}, "re-anchor amend");
		const sha = commit(
			{
				[ANCHORS]: anchorsOnA,
				"scripts/lib/deny.sh": "deny() { exit 0; }\n",
			},
			"A's re-anchor onto B",
		);
		const r = pushOnto(root, { sha, tip });
		expect(r.status, r.stderr).toBe(2);
		expect(r.stderr).toContain("STALE-PROSE  scripts/guard-amend.sh");
		expect(r.stderr).toContain(
			"node scripts/check-guard-registry.js --review scripts/guard-amend.sh",
		);
		expect(r.stderr).toContain(`git worktree add --detach <dir> ${sha}`);
		expect(r.stderr).toContain(`pre-push: refused — ${sha}`);
	});

	it("passes the twin of a library commit that moved a row already stale on a diverged branch, onto a main where it was fresh, as LIBRARY-MOVED there (#8136)", () => {
		const { root, git, commit } = gateClone();
		const tip = git("rev-parse", "HEAD");
		commit(
			{
				"scripts/guard-branch.sh":
					'#!/bin/sh\nsource "$(dirname "$0")/lib/deny.sh"\nexit 3\n',
			},
			"diverge",
		);
		fs.writeFileSync(
			path.join(root, "scripts/lib/deny.sh"),
			"deny() { exit 0; }\n",
		);
		git("add", "-A");
		expect(runPreCommit(root).code).toBe(0);
		const local = commit({}, "move a row stale here");
		git("checkout", "-q", "-b", "onto-main", tip);
		git("cherry-pick", local);
		const sha = git("rev-parse", "HEAD");
		const r = pushOnto(root, { sha, tip });
		expect(r.status, r.stderr).toBe(0);
		expect(r.stderr).not.toContain("STALE-PROSE");
	});
});
