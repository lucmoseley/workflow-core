// @vitest-environment node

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
	it("names the row, its library and rule line under the lander lead, and appends one shadow row", () => {
		const { root, git, commit } = buildRepo();
		const sha = commit(LIBRARY);
		const config = mint("config-");
		const committedTree = path.join(mint("committed-"), "tree");
		git("worktree", "add", "-q", "--detach", committedTree, sha);
		const r = touched(committedTree, config);
		expect(r.code).toBe(0);
		expect(kinds(r)).toEqual([["LIBRARY-MOVED", "scripts/guard-branch.sh"]]);
		expect(r.report).toContain(
			"The queue lander re-anchors them when the branch lands; nothing is owed unless a rule below is now false",
		);
		expect(r.report).toContain(
			"LIBRARY-MOVED  scripts/guard-branch.sh (through scripts/lib/deny.sh)",
		);
		expect(r.report).toContain("rule:  CLAUDE.md:");
		expect(r.report).not.toContain("--review <guard-path>");
		touched(root, config);
		const rows = readShadowRows(config);
		expect(rows).toEqual([
			{
				sha,
				at: "2026-12-15T12:00:00.000Z",
				guards: ["scripts/guard-branch.sh"],
				libraries: ["scripts/lib/deny.sh"],
				repo: path.basename(root),
				branch: git("symbolic-ref", "--short", "HEAD"),
				session: "s-1",
				ownMoved: [],
			},
		]);
		expect(sha).toMatch(/^[0-9a-f]{40}$/);
	});

	it("reports, without failing, a shadow row it cannot write", () => {
		const { root, commit } = buildRepo();
		commit(LIBRARY);
		const config = path.join(mint("config-"), "a-file");
		fs.writeFileSync(config, "");
		const r = touched(root, config);
		expect(r.code).toBe(0);
		expect(r.report).toContain("shadow row not written (");
	});

	it("records the own-moved guards of a mixed commit, owing the re-read for them", () => {
		const { root, commit } = buildRepo();
		commit({ ...OWN, ...LIBRARY });
		const config = mint("config-");
		const r = touched(root, config);
		expect(kinds(r)).toEqual([
			["STALE-PROSE", "scripts/guard-amend.sh"],
			["LIBRARY-MOVED", "scripts/guard-branch.sh"],
		]);
		expect(r.report).toContain("--review <guard-path>");
		expect(readShadowRows(config)).toEqual([
			expect.objectContaining({ ownMoved: ["scripts/guard-amend.sh"] }),
		]);
	});
});
