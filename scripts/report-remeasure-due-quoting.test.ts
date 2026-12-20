// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
	buildFiledBody,
	buildTicket,
	FILED,
	fixture,
	readCountLine,
	record,
	run,
	runFleetHit,
	TIER_LINE,
	trailerCheckout,
} from "./lib/report-remeasure-due-testkit.ts";

describe("a record that loses defects or credits false ones (#3907)", () => {
	it.each([
		["backticked", "`**Review tier:** standard` names the line."],
		["double-quoted", '"**Review tier:** standard" names the line.'],
		["fenced", "```\n**Review tier:** standard\n```"],
		["block-quoted", "> **Review tier:** standard"],
		["single-quoted", "'**Review tier:** standard' names the line."],
		[
			"fenced under a bullet",
			"- x\n    ```\n    **Review tier:** standard\n    ```",
		],
	])(
		"reads a %s tier as a mention, the next record keeping its tier",
		(_, mention) => {
			const { stderr, count } = runFleetHit(TIER_LINE, mention, record(1));
			expect(stderr).toBe("");
			expect(count).toMatch(/^1 commits /);
		},
	);

	it.each([
		["backticked", "`**Escaped defect:** c00000001` is the form."],
		["double-quoted", 'The rule asks for "**Escaped defect:** c00000001".'],
		[
			"curly-quoted",
			"The rule asks for \u201c**Escaped defect:** c00000001\u201d.",
		],
		["fenced", "~~~\n**Escaped defect:** c00000001 — a miss\n~~~"],
		["block-quoted", "> **Escaped defect:** c00000001 — a miss"],
		["single-quoted", "'**Escaped defect:** c00000001' is the form."],
		["curly single-quoted", "‘**Escaped defect:** c00000001’ is the form."],
		[
			"fenced under a bullet",
			"- x\n    ```\n    **Escaped defect:** c00000001\n    ```",
		],
	])("credits no defect on a %s escape", (_, mention) => {
		const { count } = runFleetHit(TIER_LINE, record(1, []), mention);
		expect(count).toMatch(/^0 commits /);
	});

	it("reads an apostrophe as no quote, so a plain escape between two still credits", () => {
		const { count } = runFleetHit(
			TIER_LINE,
			record(1, []),
			"The rule's line: **Escaped defect:** c00000001 — it isn't a mention.",
		);
		expect(count).toMatch(/^1 commits /);
	});

	it("still credits an escape written plainly", () => {
		const { count } = runFleetHit(
			TIER_LINE,
			record(1, []),
			"**Escaped defect:** c00000001 — a miss",
		);
		expect(count).toMatch(/^1 commits /);
	});

	it.each([
		["fenced", (r: string) => `\`\`\`\n${r}\n\`\`\``],
		[
			"block-quoted",
			(r: string) =>
				r
					.split("\n")
					.map((l) => `> ${l}`)
					.join("\n"),
		],
		["backticked", (r: string) => `\`${r.split("\n")[0]}\`\n- DECLINED: none`],
	])("counts no %s record", (_, wrap) => {
		const { stderr, count } = runFleetHit(TIER_LINE, wrap(record(1)));
		expect(stderr).toBe("");
		expect(count).toMatch(/^0 commits /);
	});

	it("holds the filed count on a landed sha its checkout cannot resolve, naming it, and counts it nowhere", () => {
		const fx = fixture({ hits: {}, issues: FILED, body: buildFiledBody(1) });
		trailerCheckout(fx, [{ file: "a.txt" }]);
		const unheld = "d".repeat(40);
		fx.setHits({
			"o/manta": [buildTicket(5, [], [record(5, undefined, unheld)])],
		});
		const r = run(fx);
		expect(r.stderr).toMatch(
			new RegExp(
				`^UNJUDGED: o/manta#5: could not walk landed ${unheld} .*so its commit is not counted until`,
			),
		);
		expect(r.code).toBe(0);
		const lines = r.stderr.split("\n");
		expect(lines).toHaveLength(3);
		expect(lines[1]).toBe(
			"HELD: #77 stays at 1 commits, this run reading 0; the next day's run retries",
		);
	});

	it("holds the count on an escape-only row on such a sha too", () => {
		const fx = fixture({ hits: {}, issues: FILED, body: buildFiledBody(1) });
		trailerCheckout(fx, [{ file: "a.txt" }]);
		const unheld = "d".repeat(40);
		fx.setHits({
			"o/manta": [
				buildTicket(
					5,
					[],
					[
						record(5, ["DECLINED: not one"], unheld),
						`**Escaped defect:** ${unheld} — a miss`,
					],
				),
			],
		});
		expect(run(fx).stderr).toContain("HELD: #77 stays at 1 commits");
	});

	it("goes silent and holds nothing once a record of the same review names the sha its checkout holds", () => {
		const fx = fixture({ hits: {}, issues: FILED, body: buildFiledBody(1) });
		const [held = ""] = trailerCheckout(fx, [{ file: "a.txt" }]);
		fx.setHits({
			"o/manta": [
				buildTicket(
					5,
					[],
					[record(5, undefined, "d".repeat(40)), record(5, undefined, held)],
				),
			],
		});
		const r = run(fx);
		expect(r.stderr).toBe("");
		expect(readCountLine(fx)).toMatch(/^1 commits /);
	});

	it("takes a directory or a ./ path its replay changes under as a path", () => {
		const fx = fixture({ hits: {} });
		const [first = "", second = ""] = trailerCheckout(fx, [
			{ file: "dir/sub/a.js" },
			{ file: "dir/sub/a.js" },
		]);
		const buildPathsRecord = (paths: string) =>
			`**Review findings:** base ${first}, reviewed ${second}, landed ${second}, paths ${paths}\n- FIXED: a leak (Focus)`;
		for (const paths of ["dir/sub", "dir/sub/", "./dir/sub/a.js"]) {
			fx.setHits({
				"o/manta": [buildTicket(5, [], [buildPathsRecord(paths)])],
			});
			expect(run(fx).stderr).not.toContain("NOT PATHS");
		}
	});
});
