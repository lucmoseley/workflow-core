// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
	buildFleetHit,
	buildNoTierFault,
	checkout,
	fixture,
	NOTED_RECORDS,
	OWN,
	record,
	run,
	runFleetHit,
	searches,
	sha,
	TIER_LINE,
} from "./lib/report-remeasure-due-testkit.ts";

describe("a record that loses defects or credits false ones (#3907)", () => {
	it("goes silent on a later record of the review with clean paths, taking those paths and counting its list alone", () => {
		const { stderr, count, body } = runFleetHit(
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
		const { stderr, count, body } = runFleetHit(
			record(20),
			TIER_LINE,
			record(20),
		);
		expect(stderr).toBe("");
		expect(count).toMatch(/^1 commits /);
		expect(body).toContain("1 fixed, ticketed or logged");
	});
});
