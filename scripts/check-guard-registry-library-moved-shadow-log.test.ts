// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	buildRepo,
	kinds,
	LIBRARY,
	mint,
	OWN,
	readShadowRows,
	touched,
} from "./lib/guard-registry-library-moved-testkit.ts";

describe("--touched-by names a library-moved row and logs the commit (#8136)", () => {
	it("names nothing and logs nothing for a merge bringing in a row its other parent already moved through a library (#8136)", () => {
		const { root, git, commit } = buildRepo();
		git("checkout", "-q", "-b", "side");
		commit({ "notes.txt": "side\n" });
		git("checkout", "-q", "-");
		commit(LIBRARY);
		git("checkout", "-q", "side");
		git("merge", "-q", "--no-ff", "--no-edit", "-");
		const config = mint("config-");
		const r = touched(root, config);
		expect(kinds(r)).toEqual([]);
		expect(readShadowRows(config)).toEqual([]);
	});

	it("names a detached session worktree's queue ref as the shadow row's branch", () => {
		const { root, git } = buildRepo();
		const tree = path.join(root, ".claude", "worktrees", "implement-77-abcdef");
		git("worktree", "add", "-q", "--detach", tree);
		const inTree = (...args: string[]) =>
			execFileSync("git", args, { cwd: tree, encoding: "utf8" }).trim();
		for (const [rel, body] of Object.entries(LIBRARY))
			fs.writeFileSync(path.join(tree, rel), body);
		inTree("commit", "-qam", "library");
		const config = mint("config-");
		touched(tree, config);
		expect(readShadowRows(config)).toEqual([
			expect.objectContaining({
				sha: inTree("rev-parse", "HEAD"),
				branch: "queue/implement-77-abcdef",
			}),
		]);
	});

	it("logs a merge only for a library the merge itself changed against every parent (#6784)", () => {
		const { root, git, stage } = buildRepo();
		git("checkout", "-q", "-b", "side");
		git("commit", "-q", "--allow-empty", "-m", "side");
		git("checkout", "-q", "-");
		git("merge", "-q", "--no-ff", "--no-commit", "side");
		stage(LIBRARY);
		git("commit", "-q", "--no-edit");
		const config = mint("config-");
		const r = touched(root, config);
		expect(kinds(r)).toEqual([["LIBRARY-MOVED", "scripts/guard-branch.sh"]]);
		expect(readShadowRows(config)).toEqual([
			expect.objectContaining({
				guards: ["scripts/guard-branch.sh"],
				libraries: ["scripts/lib/deny.sh"],
			}),
		]);
	});

	it("logs nothing without --shadow-log, nor for a commit that moved no row through a library", () => {
		const { root, commit } = buildRepo();
		commit(LIBRARY);
		const config = mint("config-");
		touched(root, config, []);
		commit(OWN);
		touched(root, config);
		expect(readShadowRows(config)).toEqual([]);
	});
});
