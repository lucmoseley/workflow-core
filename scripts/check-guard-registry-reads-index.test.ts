// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	hooksWiring,
	perCaseRoots,
	type Result,
	region,
	reviewIn,
	run,
	SELF_PLUGIN_HOOKS,
} from "./lib/guard-registry-testkit.ts";

const { committedRepo, mint } = perCaseRoots("guard-registry-reads-");

describe("a rule's own guard is judged on git's index, not the disk (#4517)", () => {
	const guard = "scripts/guard-new.sh";
	const twoWorktrees = (named = guard) => {
		const root = committedRepo({
			claude: region(
				`- New things are refused. **Enforced** (#9): \`${named}\` denies them.`,
			),
			files: { [SELF_PLUGIN_HOOKS]: hooksWiring(guard) },
		});
		const other = mint("wt-");
		execFileSync("git", ["worktree", "add", "-q", "--detach", other], {
			cwd: root,
		});
		fs.mkdirSync(path.join(other, "scripts"), { recursive: true });
		fs.writeFileSync(path.join(other, guard), "#!/usr/bin/env bash\n");
		return { root, other };
	};
	const buildVerdict = (r: Result) => ({
		code: r.code,
		kinds: r.kinds,
		warned: r.json.warnings.filter((w) => w.guard === guard),
	});

	it("gives the row one verdict and no digest in two worktrees, one holding the guard untracked", () => {
		const { root, other } = twoWorktrees();
		const clean = buildVerdict(run(root));
		const held = run(other);

		expect(clean).toEqual({ code: 1, kinds: ["BROKEN-CLAIM"], warned: [] });
		expect(buildVerdict(held)).toEqual(clean);
		expect(held.report).toContain(`\`git add ${guard}\``);
	});

	it("tells --review to stage an untracked guard rather than calling it absent", () => {
		const { other } = twoWorktrees();

		expect(reviewIn(other, [guard, "--sole-writer"])).toContain(
			`skipped ${guard} — on disk but not in git's index — \`git add ${guard}\``,
		);
	});

	it("takes the guard once it is in the index, before any commit", () => {
		const { other } = twoWorktrees();
		execFileSync("git", ["add", guard], { cwd: other });

		expect(run(other).kinds).not.toContain("BROKEN-CLAIM");
	});

	it("stays BROKEN-CLAIM for a guard in the index but deleted on disk", () => {
		const { other } = twoWorktrees();
		execFileSync("git", ["add", guard], { cwd: other });
		fs.rmSync(path.join(other, guard));

		expect(run(other).kinds).toEqual(["BROKEN-CLAIM"]);
	});

	it("takes a directory the rule names where the index holds a file under it", () => {
		const { other } = twoWorktrees("scripts/");
		execFileSync("git", ["add", guard], { cwd: other });

		expect(run(other).kinds).not.toContain("BROKEN-CLAIM");
	});
});
