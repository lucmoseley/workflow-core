// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	bothChangeLine,
	crissCrossed,
	GUARD,
	LIB_A,
	LIB_B,
	lines,
	repoFrom,
	resolveByHand,
} from "./lib/guard-registry-carry-testkit.ts";

describe("a criss-cross merge with two merge bases is judged against ort's virtual base (#7274)", () => {
	it("still refuses where both sides changed one library and the merge resolved it by hand (pair: carries the row where each side changed a different library)", () => {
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

	it("refuses where HEAD reverted a library to one merge base's copy and the side changed it again, both changes only against the virtual base (pair: carries the row where each side changed a different library)", () => {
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
