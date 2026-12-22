// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	buildRepo,
	byTag,
	gate,
	LIBRARY,
	OWN,
} from "./lib/guard-registry-library-moved-testkit.ts";
import {
	ACTING_ROW,
	buildImplicitRows,
	IMPLICIT_MANIFEST,
} from "./lib/guard-registry-testkit.ts";

describe("a library-only move notifies; a guard's own move refuses (#8136)", () => {
	it("refuses a guard's own edit, listing that guard alone, saying its own file changed", () => {
		const { root, stage } = buildRepo();
		stage(OWN);
		const r = gate(root);
		expect(r.code).toBe(1);
		expect(byTag(r, "NEW-FAULT")).toEqual([
			expect.stringContaining(
				"scripts/guard-amend.sh — the guard's own file changed since the last review",
			),
		]);
		expect(r.report).toContain(
			"node scripts/check-guard-registry.js --review scripts/guard-amend.sh",
		);
		expect(r.report).not.toContain("guard-branch.sh");
	});

	it("refuses an edit to a guard's implicit-behaviours row", () => {
		const { root, stage } = buildRepo();
		stage(
			buildImplicitRows({
				"scripts/act.sh": { ...ACTING_ROW, IMPLICIT: "does something else." },
			}),
		);
		const r = gate(root);
		expect(r.code).toBe(1);
		expect(byTag(r, "NEW-FAULT")).toEqual([
			expect.stringContaining(
				`scripts/act.sh — the guard's own file changed since the last review, or its row in ${IMPLICIT_MANIFEST} did`,
			),
		]);
	});

	it("refuses a mixed commit on the own-file guard only, naming the library-only guard as a notice", () => {
		const { root, stage } = buildRepo();
		stage({ ...OWN, ...LIBRARY });
		const r = gate(root);
		expect(r.code).toBe(1);
		expect(byTag(r, "NEW-FAULT")).toEqual([
			expect.stringContaining("scripts/guard-amend.sh"),
		]);
		expect(byTag(r, "NEW-NOTE")).toEqual([
			expect.stringContaining(
				"scripts/guard-branch.sh — only a library its digest reaches moved",
			),
		]);
		expect(r.report).toContain(
			"node scripts/check-guard-registry.js --review scripts/guard-amend.sh --taking scripts/guard-amend.sh\n",
		);
		expect(r.report).not.toMatch(/--review[^\n]*guard-branch/);
	});

	it("refuses own moves only in the pre-push form", () => {
		const { root, git, commit } = buildRepo();
		const tip = git("rev-parse", "HEAD");
		const library = commit(LIBRARY);
		expect(gate(root, ["--against", tip, "--head", library]).code).toBe(0);
		const own = commit(OWN);
		const r = gate(root, ["--against", tip, "--head", own]);
		expect(r.code).toBe(1);
		expect(byTag(r, "NEW-FAULT")).toEqual([
			expect.stringContaining("scripts/guard-amend.sh"),
		]);
	});
});
