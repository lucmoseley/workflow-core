// @vitest-environment node
import { describe, expect, it } from "vitest";
import { coreFile } from "./lib/core-path-testkit.ts";
import {
	buildNoTierFault,
	record,
	runFleetHit,
	sha,
	TIER_LINE,
} from "./lib/report-remeasure-due-testkit.ts";

describe("a record that loses defects or credits false ones (#3907)", () => {
	it.each([
		"- Fixed: a leak",
		"- **FIXED**: a leak",
		"* FIXED: a leak",
		"1. FIXED: a leak",
		"- fixed: a leak",
		"- Ticketed #9: a leak",
		"FIXED: a leak",
		"- [x] FIXED: a leak",
		"- [FIXED]: a leak",
		"- ✅ FIXED: a leak",
		"- (FIXED): a leak",
		"- Standards: FIXED a leak",
		"- ~~FIXED~~: a leak",
		"- _Fixed_: a leak",
		"– FIXED: a leak",
		"• FIXED: a leak",
		"- Fix: a leak",
		"- Fixes: a leak",
		"- TICKET #12: a leak",
		"- Ticket #12: a leak",
		"- Fixing: a leak",
		"- TICKETING: a leak",
	])("reports %s as misspelt, counting it 0", (line) => {
		const { stderr, count } = runFleetHit(
			TIER_LINE,
			`${record(1, []).split("\n")[0]}\n${line} (Focus)`,
		);
		expect(stderr).toMatch(
			/^MISSPELT: o\/fleet#9 has a record, landed c0+1, with 1 disposition line not spelt - FIXED, - TICKETED or - LOGGED, so they count 0 until it is corrected: post a record of the same review with each line spelt - FIXED, - TICKETED or - LOGGED, as /,
		);
		expect(count).toMatch(/^0 commits /);
	});

	it("takes a declined line and prose starting with the word as no misspelling, and goes silent on a respelt record", () => {
		const head = record(1, []).split("\n")[0];
		expect(
			runFleetHit(
				TIER_LINE,
				`${head}\n- DECLINED: its FIXED label was wrong (Spec)\n- Declined: not one\nFixed by the next commit.`,
			).stderr,
		).toBe("");
		const respelt = runFleetHit(
			TIER_LINE,
			`${head}\n- Fixed: a leak (Focus)`,
			`${head}\n- FIXED: a leak (Focus)`,
		);
		expect(respelt.stderr).toBe("");
		expect(respelt.count).toMatch(/^1 commits /);
	});

	it("reports a tier in no known word, once, until a known one follows, counting nothing under it", () => {
		const mistier = "**Review tier:** mission critical — a money rule";
		const { stderr, count } = runFleetHit(mistier, record(1));
		expect(stderr).toBe(
			`UNKNOWN TIER: o/fleet#9 has a tier in no known word, so no record under it is counted until a line of standard, escalated or mission-critical follows, as \`${coreFile("scripts/lib/rule-text.sh")} review-tier-records\` says: ${mistier}\n${buildNoTierFault("o/fleet#9", sha("c", 1), "the tier mission")}\n`,
		);
		expect(count).toMatch(/^0 commits /);
		const late = runFleetHit(mistier, record(1), "**Review tier:** escalated");
		expect(late.stderr).toBe(
			`${buildNoTierFault("o/fleet#9", sha("c", 1), "the tier mission")}\n`,
		);
		const corrected = runFleetHit(
			mistier,
			"**Review tier:** mission-critical",
			record(1),
		);
		expect(corrected.stderr).toBe("");
		expect(corrected.count).toMatch(/^1 commits /);
	});
});
