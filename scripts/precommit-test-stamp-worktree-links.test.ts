// @vitest-environment node
// #8184

import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { buildNeedsGen } from "./lib/precommit-test-stamp-testkit.ts";

it("links each gitignored path worktreeLinks declares into the pre-lock worktree, skipping one the checkout lacks, so a suite reading it goes green (#1767; pair: refuses a pre-lock suite red on an undeclared gitignored file)", () => {
	const f = buildNeedsGen({
		commands: { test: "sh stub.sh" },
		worktreeLinks: ["gen.txt", "absent/none.txt"],
	});
	const r = f.commitPaths();
	expect(r.code, r.out).toBe(0);
	expect(r.landed).toBe(true);
	expect(r.runs).toEqual(["lock=0 stamp=unset staged=a.txt"]);
	expect(f.git("ls-files", "--", "gen.txt").trim()).toBe("");
	expect(fs.readFileSync(path.join(f.root, "gen.txt"), "utf8")).toBe(
		"generated\n",
	);
	expect(r.otherWorktrees).toEqual([]);
});
