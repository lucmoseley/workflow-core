// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	anchoredRepo,
	mergeLibraryFromSide,
	runTouchedBy,
} from "./lib/guard-registry-landing-testkit.ts";
import {
	ANCHORS,
	buildOwnClaimsEnv,
	reviewIn,
	run,
} from "./lib/guard-registry-testkit.ts";

describe("--touched-by <rev>, the post-commit notice (#2375)", () => {
	it("names a guard whose library the commit changed as LIBRARY-MOVED, through it, with its rule and the lander's re-anchor (#8136)", () => {
		const { root, commit } = anchoredRepo();
		commit("scripts/lib/deny.sh", "deny() { exit 0; }\n");
		const r = runTouchedBy(root);
		expect(r.code).toBe(0);
		expect(r.json.warnings.map((w) => [w.kind, w.guard])).toEqual([
			["LIBRARY-MOVED", "scripts/guard-branch.sh"],
		]);
		expect(r.report).toContain(
			"LIBRARY-MOVED  scripts/guard-branch.sh (through scripts/lib/deny.sh)",
		);
		expect(r.report).toContain("rule:  CLAUDE.md:");
		expect(r.report).toContain(
			"The queue lander re-anchors them when the branch lands; nothing is owed unless a rule below is now false",
		);
	});

	it("names a guard whose library a merge brought in from its second parent, on a one-digest row (#6345)", () => {
		const r = mergeLibraryFromSide({ oneDigest: true });
		expect(r.code).toBe(0);
		expect(r.json.warnings.map((w) => [w.kind, w.guard])).toEqual([
			["STALE-PROSE", "scripts/guard-branch.sh"],
		]);
		expect(r.report).toContain(
			"STALE-PROSE  scripts/guard-branch.sh (through scripts/lib/deny.sh)",
		);
	});

	it("names nothing for a row its second parent already moved only through a library (#8136)", () => {
		const r = mergeLibraryFromSide({ oneDigest: false });
		expect(r.code).toBe(0);
		expect(r.json.warnings).toEqual([]);
	});

	it("is OK for a merge whose second parent brought only files no guard hashes (#6345)", () => {
		const { root, git, commit } = anchoredRepo();
		git("checkout", "-qb", "side");
		fs.mkdirSync(path.join(root, "docs"), { recursive: true });
		commit("docs/note.md", "unrelated\n");
		git("checkout", "-q", "-");
		commit("scripts/lib/deny.sh", "deny() { exit 0; }\n");
		git("merge", "--no-ff", "-qm", "merge side", "side");
		const r = runTouchedBy(root);
		expect(r.code).toBe(0);
		expect(r.json.warnings).toEqual([]);
	});

	it("is OK where the commit re-anchored what it changed", () => {
		const { root, commit } = anchoredRepo();
		fs.writeFileSync(
			path.join(root, "scripts", "guard-amend.sh"),
			"#!/bin/sh\nexit 1\n",
		);
		reviewIn(root, ["scripts/guard-amend.sh"], buildOwnClaimsEnv(root));
		commit("scripts/guard-amend.sh", "#!/bin/sh\nexit 1\n", [ANCHORS]);
		const r = runTouchedBy(root);
		expect(r.code).toBe(0);
		expect(r.json.warnings).toEqual([]);
	});

	it("leaves a guard stale from before to the full run, where this commit did not touch it", () => {
		const { root, commit } = anchoredRepo();
		commit("scripts/guard-amend.sh", "#!/bin/sh\nexit 1\n");
		commit(
			"CLAUDE.md",
			`${fs.readFileSync(path.join(root, "CLAUDE.md"), "utf8")}\n`,
		);
		expect(runTouchedBy(root).json.warnings).toEqual([]);
		expect(run(root).json.warnings.map((w) => w.guard)).toEqual([
			"scripts/guard-amend.sh",
		]);
	});
});
