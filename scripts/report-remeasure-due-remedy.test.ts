// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
	buildNoTierFault,
	checkout,
	DELETE_RECORD,
	fixture,
	NOTED_RECORDS,
	OWN,
	record,
	run,
	runFleetHit,
	sha,
	TIER_LINE,
} from "./lib/report-remeasure-due-testkit.ts";

describe("a record that loses defects or credits false ones (#3907)", () => {
	it.each([
		[3817, ["scripts/write-secret.js.", "and", "joined", "fixes."]],
		[
			3826,
			[
				"scripts/test_write_secret_tty.py. Landed names the commit queued on landing",
				"not yet on main.",
			],
		],
		[
			2085,
			[
				"scripts/lib/atomic-write.test.ts and the 27 routed sites",
				"tests and manifest in that commit",
			],
		],
	] as const)(
		"reports #%s's filed record as holding a note, and lists it with no paths",
		(n, entries) => {
			const { stderr, count, body } = runFleetHit(
				TIER_LINE,
				`${NOTED_RECORDS[n]}\n- FIXED: a leak (Focus)`,
			);
			expect(stderr).toMatch(/^NOT PATHS: o\/fleet#9 has a record, landed /);
			for (const entry of entries) expect(stderr).toContain(`"${entry}"`);
			expect(stderr).toMatch(
				/post a record of the same review with the marker's paths= less any of "[^\n]+" it names, as no file changes under them in its replay, and no note after them/,
			);
			expect(stderr).not.toContain('"scripts/lib/read-hidden.js"');
			expect(stderr).not.toContain('"scripts/lib/atomic-write.js"');
			expect(count).toMatch(/^1 commits /);
			expect(body).not.toContain("paths ");
		},
	);

	describe("a remedy no post can meet says to edit the old comment (#4007)", () => {
		it("keeps reporting a standard review's record under plain prose, and goes silent once it is deleted", () => {
			const held = runFleetHit(
				"**Review tier:** standard",
				record(1),
				"A prose note.",
			);
			expect(held.stderr).toBe(
				`${buildNoTierFault("o/fleet#9", sha("c", 1), "the tier standard")}\n`,
			);
			expect(
				runFleetHit("**Review tier:** standard", "A prose note.").stderr,
			).toBe("");
		});

		it("needs a deleted record's list gone too, as its lines would read as cut off from a record above it in the comment", () => {
			const later = record(2);
			const headOnly = later.replace(
				"**Review findings:**",
				"Review findings:",
			);
			expect(
				runFleetHit(TIER_LINE, `${record(1)}\n${headOnly}`).stderr,
			).toMatch(/^CUT OFF: /);
			expect(runFleetHit(TIER_LINE, record(1)).stderr).toBe("");
		});

		it("keeps reporting a record whose correction shares neither its tree nor its base and paths, and counts only the correction once it is deleted", () => {
			const old = `${NOTED_RECORDS[2085]}\n- FIXED: a leak (Focus)`;
			const corrected = [
				`**Review findings:** base ${sha("a", 1)}, reviewed ${sha("f", 1)}, landed 19ba39677, paths scripts/lib/atomic-write.js`,
				"- FIXED: a leak (Focus)",
			].join("\n");
			const held = runFleetHit(TIER_LINE, old, corrected);
			expect(held.stderr).toMatch(/^NOT PATHS: o\/fleet#9 /);
			expect(held.stderr).toContain(DELETE_RECORD);
			expect(held.body).toContain("2 fixed, ticketed or logged");

			const retired = runFleetHit(
				TIER_LINE,
				"The old record, deleted.",
				corrected,
			);
			expect(retired.stderr).toBe("");
			expect(retired.body).toContain(`base ${sha("a", 1)}`);
			expect(retired.body).toContain("1 fixed, ticketed or logged");
		});

		it("goes silent on a record naming the landed tree once a record with its base, paths and landed sha names the pin", () => {
			const fx = fixture({ hits: {} });
			const rev = checkout(fx);
			const landed = rev("l1");
			const buildLine = (reviewed: string) =>
				`**Review findings:** base ${rev("base")}, reviewed ${reviewed}, landed ${landed}, paths quote.ts\n- FIXED: a leak (Focus)`;
			fx.setHits({
				[OWN]: [
					{
						number: 7,
						updated: "2026-11-01",
						comments: [
							TIER_LINE,
							buildLine(rev(`${landed}^{tree}`)),
							buildLine(rev("refs/pre-fix")),
						],
					},
				],
			});
			expect(run(fx)).toEqual({ code: 0, stdout: "", stderr: "" });
		});
	});
});
