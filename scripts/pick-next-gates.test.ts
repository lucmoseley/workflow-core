// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
	daysAgo,
	installPickNextHarness,
	run,
	WITA_OFFSET_MS,
} from "./lib/pick-next-testkit.ts";

installPickNextHarness();

describe("a date gate in the body (mantahostels#85)", () => {
	const isoIn = (n: number) =>
		new Date(Date.now() + WITA_OFFSET_MS + n * 86_400_000)
			.toISOString()
			.slice(0, 10);
	const gate = (n: number, why = "waiting on Bunkward") =>
		`Some body text.\n\n**Gated until:** ${isoIn(n)} — ${why}\n\nMore text.`;

	it("holds a gated issue out of the shortlist and says until when", async () => {
		const r = await run({
			issues: [{ number: 1 }, { number: 85, body: gate(9) }],
		});
		expect(r.order()).toEqual([1]);
		expect(r.out).toMatch(
			new RegExp(
				`#85\\s+held until ${isoIn(9)}, 9d left — waiting on Bunkward`,
			),
		);
	});

	it("still prints it under the waiting banner, to be chased anyway", async () => {
		const r = await run({
			issues: [
				{ number: 1 },
				{ number: 85, body: gate(9), labels: ["waiting:external"] },
			],
			timeline: {
				85: [
					{ label: "waiting:external", created_at: daysAgo(5), actor: "luc" },
				],
			},
		});
		expect(r.order()).toEqual([1]);
		expect(r.out).toMatch(
			/not in the shortlist: gated until .* — chase it anyway/,
		);
	});

	it("lets the issue back in once the date is reached, and says the gate lapsed", async () => {
		const r = await run({
			issues: [{ number: 1 }, { number: 85, body: gate(-1) }],
		});
		expect(r.order()).toContain(85);
		expect(r.out).toMatch(
			new RegExp(`#85\\s+LAPSED ${isoIn(-1)} — back in the batch`),
		);
	});

	it("gates nothing on a date it cannot read, and says so rather than failing quietly", async () => {
		const r = await run({
			issues: [
				{ number: 85, body: "**Gated until:** next Tuesday — a chase is due" },
			],
		});
		expect(r.order()).toContain(85);
		expect(r.out).toMatch(
			/#85\s+UNREADABLE DATE `next Tuesday — a chase is due` — GATING NOTHING/,
		);
	});

	it("reports a gate with no reason rather than refusing to gate", async () => {
		const r = await run({
			issues: [
				{ number: 1 },
				{ number: 85, body: `**Gated until:** ${isoIn(5)}` },
			],
		});
		expect(r.order()).toEqual([1]);
		expect(r.out).toMatch(/#85\s+held until .*5d left — no reason given/);
	});

	it("carries every gate into --json, lapsed and unreadable ones included", async () => {
		const r = await run(
			{
				issues: [
					{ number: 85, body: gate(9) },
					{ number: 86, body: gate(-2, "lapsed one") },
					{ number: 87, body: "**Gated until:** soon — bad" },
				],
			},
			["--json"],
		);
		const g = r.json().gated;
		expect(g.map((x: { number: number }) => x.number)).toEqual([85, 86, 87]);
		expect(g[0]).toMatchObject({ active: true, until: isoIn(9), daysLeft: 9 });
		expect(g[1]).toMatchObject({ active: false, reason: "lapsed one" });
		expect(g[2]).toMatchObject({ active: false, malformed: "soon — bad" });
	});
});

describe("a data-condition gate in the body (mantahostels#1419)", () => {
	const isoIn = (n: number) =>
		new Date(Date.now() + WITA_OFFSET_MS + n * 86_400_000)
			.toISOString()
			.slice(0, 10);
	const gateCondition =
		"the eleven tickets have cleared the 5-day rework horizon";
	const gateCommand = "python3 scan_rework.py";
	const abandonCondition = "the label stops being applied";
	const gateOn = (cond = gateCondition, cmd: string | null = gateCommand) =>
		`Some body text.\n\n**Gated on:** ${cond}${cmd ? ` — check: ${cmd}` : ""} — abandon if: ${abandonCondition}\n\nMore text.`;

	it("holds a conditioned issue out of the shortlist and prints its line", async () => {
		const r = await run({
			issues: [{ number: 1 }, { number: 1215, body: gateOn() }],
		});
		expect(r.order()).toEqual([1]);
		expect(r.out).toMatch(
			new RegExp(
				`#1215\\s+held on ${gateCondition} — check: ${gateCommand} — abandon if: ${abandonCondition}`,
			),
		);
	});

	it("heads the banner with both spellings", async () => {
		const r = await run({ issues: [{ number: 1215, body: gateOn() }] });
		expect(r.out).toMatch(/GATED BY A LINE IN THE BODY/);
		expect(r.out).toMatch(/\*\*Gated until:\*\* YYYY-MM-DD/);
		expect(r.out).toMatch(/\*\*Gated on:\*\* <condition>/);
	});

	it("interleaves a dated and a conditioned issue by number under one banner", async () => {
		const r = await run({
			issues: [
				{ number: 1215, body: gateOn() },
				{
					number: 85,
					body: `**Gated until:** ${isoIn(9)} — chase Bunkward`,
				},
			],
		});
		const lines = r.out.split("\n");
		const banners = lines.filter((l) => /GATED BY A LINE/.test(l));
		expect(banners).toHaveLength(1);
		const dated = lines.findIndex((l) => /#85\s+held until/.test(l));
		const conditioned = lines.findIndex((l) => /#1215\s+held on/.test(l));
		expect(dated).toBeGreaterThan(-1);
		expect(conditioned).toBeGreaterThan(dated);
	});

	it("prints both footers, the date one and the judge-it-yourself one (#2279)", async () => {
		const r = await run({ issues: [{ number: 1215, body: gateOn() }] });
		expect(r.out).toMatch(
			/Move the date or delete the line; nothing expires it/,
		);
		expect(r.out).toMatch(
			/The `check:` on a condition gate is yours to run and judge/,
		);
		expect(r.out).toMatch(/`check-gates.js --issue <n>`, and on met/);
		expect(r.out).toMatch(/launching `\/triage <n>`\s+on a changed reading/);
		expect(r.out).toMatch(/`abandon if:` alone retires one unmet/);
	});

	it("says `check: none stated` where no command is given", async () => {
		const r = await run({
			issues: [
				{
					number: 1105,
					body: gateOn("an `opusplan` session has happened", null),
				},
			],
		});
		expect(r.order()).not.toContain(1105);
		expect(r.out).toMatch(
			/#1105\s+held on .* — check: none stated — abandon if:/,
		);
	});

	it("names the reason for a malformed gate that reads well-formed on its own", async () => {
		const r = await run({
			issues: [
				{
					number: 1215,
					body: "**Gated on:** rerun — check: the corpus first — check: `scan.py` — abandon if: retired",
				},
			],
		});
		expect(r.order()).toContain(1215);
		expect(r.out).toMatch(
			/#1215\s+MALFORMED GATE \(more than one `— check:`\)/,
		);
	});

	it("gates nothing when a body carries both markers, and says which defect", async () => {
		const r = await run({
			issues: [
				{
					number: 1215,
					body: `**Gated until:** ${isoIn(9)} — guessed\n\n**Gated on:** ${gateCondition} — abandon if: ${abandonCondition}`,
				},
			],
		});
		expect(r.order()).toContain(1215);
		expect(r.out).toMatch(/#1215\s+TWO GATE LINES, a date and a condition/);
		expect(r.out).not.toMatch(/#1215\s+held until/);
		expect(r.out).not.toMatch(/#1215\s+held on/);
	});

	it("carries conditioned issues in a sibling array, leaving `gated[]` alone", async () => {
		const r = await run(
			{
				issues: [
					{ number: 85, body: `**Gated until:** ${isoIn(9)} — chase` },
					{ number: 1105, body: gateOn("a session has happened", null) },
					{ number: 1215, body: gateOn() },
					{ number: 1216, body: "**Gated on:** enough samples exist" },
				],
			},
			["--json"],
		);
		const j = r.json();
		expect(j.gated.map((x: { number: number }) => x.number)).toEqual([85]);
		expect(j.gated[0]).toMatchObject({ active: true, until: isoIn(9) });
		expect(j.gatedOn.map((x: { number: number }) => x.number)).toEqual([
			1105, 1215, 1216,
		]);
		expect(j.gatedOn[0]).toMatchObject({
			condition: "a session has happened",
			command: null,
			abandonIf: abandonCondition,
			holding: true,
			malformed: null,
		});
		expect(j.gatedOn[1]).toMatchObject({ command: gateCommand, holding: true });
		expect(j.gatedOn[2]).toMatchObject({
			holding: false,
			malformed: "enough samples exist",
			malformedReason: "no `— abandon if:`",
			condition: null,
		});
	});

	it("flags a two-marker issue in the JSON, not only in the printed banner", async () => {
		const r = await run(
			{
				issues: [
					{
						number: 1215,
						body: `**Gated until:** ${isoIn(9)} — guessed\n\n**Gated on:** ${gateCondition} — abandon if: ${abandonCondition}`,
					},
					{ number: 1216, body: gateOn() },
				],
			},
			["--json"],
		);
		const j = r.json();
		expect(j.gated[0]).toMatchObject({
			number: 1215,
			active: false,
			daysLeft: 9,
			bothMarkers: true,
		});
		expect(j.gatedOn[0]).toMatchObject({
			number: 1215,
			holding: false,
			bothMarkers: true,
		});
		expect(j.gatedOn[1]).toMatchObject({
			number: 1216,
			holding: true,
			bothMarkers: false,
		});
	});
});
