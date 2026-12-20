// @vitest-environment node
import { describe, expect, it } from "vitest";
import { coreFile } from "./lib/core-path-testkit.ts";
import {
	buildFleetHit,
	buildNoTierFault,
	checkout,
	fixture,
	NOTED_RECORDS,
	OWN,
	read,
	record,
	run,
	searches,
	sha,
	TIER_LINE,
} from "./lib/report-remeasure-due-testkit.ts";

describe("a record that loses defects or credits false ones (#3907)", () => {
	it("goes silent on a later record of the review with clean paths, taking those paths and counting its list alone", () => {
		const { stderr, count, body } = read(
			TIER_LINE,
			`${NOTED_RECORDS[3817]}\n- FIXED: a leak (Focus)`,
			`${NOTED_RECORDS[3817].replace(/\. scripts\/write-secret\.test.*/, "")}\n- FIXED: a leak (Focus)`,
		);
		expect(stderr).toBe("");
		expect(count).toMatch(/^1 commits /);
		expect(body).toContain("paths scripts/lib/read-hidden.js");
		expect(body).toContain("scripts/write-secret.js;");
		expect(body).toContain("1 fixed, ticketed or logged");
	});

	it("judges paths by the record's replay in its checkout: a path-shaped entry git never changed is named, one that joined with the fixes is not", () => {
		const fx = fixture({ hits: {} });
		const rev = checkout(fx);
		const buildRecordHead = (paths: string) =>
			`**Review findings:** base ${rev("base")}, reviewed ${rev("refs/pre-fix")}, landed ${rev("HEAD")}, paths ${paths}\n- FIXED: a leak (Focus)`;
		fx.setHits({
			[OWN]: [
				{
					number: 1,
					updated: "2026-11-01",
					comments: [
						TIER_LINE,
						buildRecordHead("quote.ts .claude/workflow-core.json"),
					],
				},
			],
		});
		expect(run(fx).stderr).toBe("");
		fx.setHits({
			[OWN]: [
				{
					number: 1,
					updated: "2026-11-01",
					comments: [TIER_LINE, buildRecordHead("quote.ts scripts/nowhere.ts")],
				},
			],
		});
		const r = run(fx);
		expect(r.code).toBe(0);
		expect(r.stderr).toMatch(/^NOT PATHS: o\/wfc#1 has a record, landed /);
		expect(r.stderr).toContain('hold "scripts/nowhere.ts", no path');
	});

	it("reports a record under no tier or the standard tier, searching for records so a ticket with no tier line is read at all", () => {
		const fx = fixture({
			hits: {
				"o/fleet": [
					buildFleetHit(record(20)),
					{
						...buildFleetHit("**Review tier:** standard", record(21)),
						number: 10,
					},
				],
			},
		});
		expect(run(fx)).toEqual({
			code: 0,
			stdout: "",
			stderr: [
				buildNoTierFault("o/fleet#9", sha("c", 20), "no tier line"),
				buildNoTierFault("o/fleet#10", sha("c", 21), "the tier standard"),
			]
				.map((fault) => `${fault}\n`)
				.join(""),
		});
		for (const q of searches(fx)) expect(q).toContain('"Review findings"');
	});

	it("goes silent once the record is restated under a counted tier, counting its list once", () => {
		const { stderr, count, body } = read(record(20), TIER_LINE, record(20));
		expect(stderr).toBe("");
		expect(count).toMatch(/^1 commits /);
		expect(body).toContain("1 fixed, ticketed or logged");
	});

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
		const { stderr, count } = read(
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
			read(
				TIER_LINE,
				`${head}\n- DECLINED: its FIXED label was wrong (Spec)\n- Declined: not one\nFixed by the next commit.`,
			).stderr,
		).toBe("");
		const respelt = read(
			TIER_LINE,
			`${head}\n- Fixed: a leak (Focus)`,
			`${head}\n- FIXED: a leak (Focus)`,
		);
		expect(respelt.stderr).toBe("");
		expect(respelt.count).toMatch(/^1 commits /);
	});

	it("reports a tier in no known word, once, until a known one follows, counting nothing under it", () => {
		const mistier = "**Review tier:** mission critical — a money rule";
		const { stderr, count } = read(mistier, record(1));
		expect(stderr).toBe(
			`UNKNOWN TIER: o/fleet#9 has a tier in no known word, so no record under it is counted until a line of standard, escalated or mission-critical follows, as \`${coreFile("scripts/lib/rule-text.sh")} review-tier-records\` says: ${mistier}\n${buildNoTierFault("o/fleet#9", sha("c", 1), "the tier mission")}\n`,
		);
		expect(count).toMatch(/^0 commits /);
		const late = read(mistier, record(1), "**Review tier:** escalated");
		expect(late.stderr).toBe(
			`${buildNoTierFault("o/fleet#9", sha("c", 1), "the tier mission")}\n`,
		);
		const corrected = read(
			mistier,
			"**Review tier:** mission-critical",
			record(1),
		);
		expect(corrected.stderr).toBe("");
		expect(corrected.count).toMatch(/^1 commits /);
	});
});
