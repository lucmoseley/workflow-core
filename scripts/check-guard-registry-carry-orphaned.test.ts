// @vitest-environment node
// #8184

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	ADDED,
	buildEnv,
	GUARD,
	mainChangedA,
	mergeRepo,
	type Repo,
	repoFrom,
	reviewDroppingOwnDigests,
	sideAddsGuard,
	stateOf,
} from "./lib/guard-registry-carry-testkit.ts";
import {
	ANCHORS,
	buildOwnClaimsEnv,
	hooksWiring,
	readAnchors,
	region,
	run,
	SELF_PLUGIN_HOOKS,
} from "./lib/guard-registry-testkit.ts";

describe("a merge drops an orphaned row the merged-in side deleted and HEAD re-anchored (#6684)", () => {
	const sideDeletesGuard = ({ root, git }: Repo) => {
		git("checkout", "-q", "side");
		fs.rmSync(path.join(root, GUARD));
		fs.writeFileSync(path.join(root, "CLAUDE.md"), region());
		fs.writeFileSync(path.join(root, SELF_PLUGIN_HOOKS), hooksWiring());
		reviewDroppingOwnDigests(root, [GUARD], buildOwnClaimsEnv(root));
		git("add", "-A");
		git("commit", "-qm", "side deletes the guard");
		git("checkout", "-q", "main");
	};
	const sideDeletedMainChanged = stateOf(sideDeletesGuard, mainChangedA);

	it("commits the merge with the row gone, where the anchors driver kept HEAD's re-anchor", () => {
		const { root, git, tryGit, hooks } = repoFrom(sideDeletedMainChanged);
		hooks();

		git("merge", "--no-ff", "--no-commit", "side");
		expect(readAnchors(root)).toHaveProperty([GUARD]);
		const r = tryGit("commit", "--no-edit");

		expect(r.status, r.stderr).toBe(0);
		expect(r.stderr).toContain(`dropped ${GUARD}'s row in the merge`);
		expect(JSON.parse(git("show", `HEAD:${ANCHORS}`))).not.toHaveProperty([
			GUARD,
		]);
		expect(git("status", "--porcelain")).toBe("");
	});

	it("refuses a plain `git merge` at pre-merge-commit, and `git commit --no-edit` finishes it with the row dropped", () => {
		const { git, tryGit, hooks } = repoFrom(sideDeletedMainChanged);
		hooks();

		const merged = tryGit("merge", "--no-ff", "--no-edit", "side");
		expect(merged.status).not.toBe(0);
		expect(merged.stderr).toContain(`drops ${GUARD}'s row in the merge`);
		expect(merged.stderr).toContain("git commit --no-edit");

		const r = tryGit("commit", "--no-edit");
		expect(r.status, r.stderr).toBe(0);
		expect(JSON.parse(git("show", `HEAD:${ANCHORS}`))).not.toHaveProperty([
			GUARD,
		]);
	});

	it("keeps refusing an orphaned row both parents hold, its pair", () => {
		const { root, git } = repoFrom(mainChangedA);
		git("checkout", "-q", "side");
		fs.rmSync(path.join(root, GUARD));
		fs.writeFileSync(path.join(root, "CLAUDE.md"), region());
		fs.writeFileSync(path.join(root, SELF_PLUGIN_HOOKS), hooksWiring());
		git("add", "-A");
		git("commit", "-qm", "side deletes the guard, keeping its row");
		git("checkout", "-q", "main");

		git("merge", "--no-ff", "--no-commit", "side");
		const r = run(root, ["--against", "HEAD"], { env: buildEnv(root) });

		expect(r.code).toBe(1);
		expect(r.json).toHaveProperty("dropped", []);
		expect(r.report).toContain(`ORPHAN-ANCHOR  ${GUARD}`);
	});

	it("never drops the row of a guard one side added, which the merge base holds none of", () => {
		const repo = mergeRepo();
		const { root, git } = repo;
		sideAddsGuard(repo);

		git("merge", "--no-ff", "--no-commit", "side");
		const claude = fs.readFileSync(path.join(root, "CLAUDE.md"), "utf8");
		fs.writeFileSync(
			path.join(root, "CLAUDE.md"),
			claude.slice(0, claude.lastIndexOf("## Conventions")),
		);
		git("add", "CLAUDE.md");
		const r = run(root, ["--against", "HEAD"], { env: buildEnv(root) });

		expect(r.code).toBe(1);
		expect(r.json).toHaveProperty("dropped", []);
		expect(r.report).toContain(`ORPHAN-ANCHOR  ${ADDED}`);
	});
});
