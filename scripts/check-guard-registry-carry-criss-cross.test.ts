// @vitest-environment node
// #8184

import { describe, expect, it } from "vitest";
import {
	crissCrossed,
	GUARD,
	LIB_A,
	LIB_B,
	lines,
	repoFrom,
} from "./lib/guard-registry-carry-testkit.ts";

describe("a criss-cross merge with two merge bases is judged against ort's virtual base (#7274)", () => {
	it("carries the row where each side changed a different library since the virtual base, though both heads hold a change to one of them past the bases (pair: still refuses where both sides changed one library)", () => {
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
});
