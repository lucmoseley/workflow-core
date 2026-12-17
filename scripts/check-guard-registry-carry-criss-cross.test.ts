// @vitest-environment node
// #8184

import { describe, expect, it } from "vitest";
import {
	bothChangeLine,
	GUARD,
	LIB_A,
	LIB_B,
	lines,
	type Repo,
	repoFrom,
	resolveByHand,
	stateOf,
} from "./lib/guard-registry-carry-testkit.ts";

describe("a criss-cross merge with two merge bases is judged against ort's virtual base (#7274)", () => {
	const crissCross = (repo: Repo) => {
		const { git, change } = repo;
		change("main", { [LIB_B]: lines("b() { exit 1; }") });
		const a1 = git("rev-parse", "main").trim();
		change("side", { "s.txt": lines("side") }, { stale: true });
		git("merge", "--no-ff", "-qm", "main takes side", "side");
		git("checkout", "-q", "side");
		git("merge", "--no-ff", "-qm", "side takes main", a1);
		git("checkout", "-q", "main");
		expect(
			git("merge-base", "--all", "main", "side").trim().split("\n"),
		).toHaveLength(2);
	};
	const crissCrossed = stateOf(crissCross);

	it("carries the row where each side changed a different library since the virtual base, though both heads hold a change to one of them past the bases", () => {
		const repo = repoFrom(crissCrossed);
		repo.change("main", { [LIB_A]: lines("a() { exit 1; }") });
		repo.change("side", { [LIB_B]: lines("b() { exit 2; }") });
		repo.hooks();

		repo.git("merge", "--no-ff", "--no-commit", "side");
		const r = repo.tryGit("commit", "--no-edit");

		expect(r.status, r.stderr).toBe(0);
		expect(r.stderr).toContain(`carried ${GUARD} across the merge`);
		expect(r.stderr).not.toContain("merge bases");
		expect(repo.git("status", "--porcelain")).toBe("");
		expect(repo.fresh()).toBe(true);
	});

	it("still refuses where both sides changed one library and the merge resolved it by hand", () => {
		const repo = repoFrom(crissCrossed);
		bothChangeLine(repo.change);
		repo.hooks();

		resolveByHand(repo);
		const r = repo.tryGit("commit", "--no-edit");

		expect(r.status).not.toBe(0);
		expect(r.stderr).toContain(
			`not carried ${GUARD} — both sides changed ${LIB_A}`,
		);
	});

	it("refuses where HEAD reverted a library to one merge base's copy and the side changed it again, both changes only against the virtual base", () => {
		const repo = repoFrom(crissCrossed);
		repo.change("main", { [LIB_B]: lines("b() { :; }") });
		repo.change("side", { [LIB_B]: lines("b() { exit 2; }") });
		repo.hooks();

		const merged = repo.tryGit("merge", "--no-ff", "--no-commit", "side");
		expect(merged.status).not.toBe(0);
		repo.git("checkout", "--theirs", "--", LIB_B);
		repo.git("add", LIB_B);
		const r = repo.tryGit("commit", "--no-edit");

		expect(r.status).not.toBe(0);
		expect(r.stderr).toContain(
			`not carried ${GUARD} — both sides changed ${LIB_B}`,
		);
	});
});
