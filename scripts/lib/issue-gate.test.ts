// @vitest-environment node

import { describe, expect, it, vi } from "vitest";
import MEASURED from "./fixtures/gate-cited-bases.json" with { type: "json" };
import { OVERRIDE_LINE, REVIEWED_LINE } from "./gate-judge-fake.ts";
import type {
	BasisFault,
	CitedIssue,
	Follow,
	FollowRecord,
} from "./issue-gate.js";
import {
	basisFaults,
	basisRefusal,
	faultsAdded,
	gateOf,
	gateOnOf,
	gateRuleHandover,
	isNewlyGated,
	isRunsByDue,
	resolveGate,
	secondMapVerdict,
	selfReviewRefusal,
	UNFILLED_DESTINATION,
	wordedBasisFaults,
} from "./issue-gate.js";
import { readRuleText } from "./rule-text.js";

const WITA_25_UTC_24 = Date.parse("2026-08-24T17:00:00Z");
const BOTH_24 = Date.parse("2026-08-24T02:00:00Z");
const WITA_24_UTC_23 = Date.parse("2026-08-23T17:00:00Z");

describe("the day a gate turns on", () => {
	it("is spent on the date it names, not the day after", () => {
		expect(gateOf("**Gated until:** 2026-08-24 — x", BOTH_24)).toMatchObject({
			active: false,
			daysLeft: 0,
		});
	});

	it("still holds the day before", () => {
		expect(
			gateOf(
				"**Gated until:** 2026-08-24 — x",
				Date.parse("2026-08-23T02:00:00Z"),
			),
		).toMatchObject({ active: true, daysLeft: 1 });
	});

	it("lapses on WITA's midnight, not UTC's", () => {
		expect(
			gateOf("**Gated until:** 2026-08-24 — x", WITA_24_UTC_23),
		).toMatchObject({ active: false, daysLeft: 0 });
	});

	it("counts the days left on WITA's calendar too", () => {
		expect(
			gateOf("**Gated until:** 2026-08-26 — x", WITA_25_UTC_24),
		).toMatchObject({ active: true, daysLeft: 1 });
	});
});

describe("what it reads out of a body", () => {
	it("returns null where the body carries no marker", () => {
		expect(gateOf("no marker here", BOTH_24)).toBeNull();
	});

	it("ignores a marker that is not at the head of its own line", () => {
		expect(gateOf("see **Gated until:** 2026-09-01 — x", BOTH_24)).toBeNull();
	});

	it("takes the reason after an em dash, en dash or spaced hyphen", () => {
		for (const sep of ["—", "–", "-"])
			expect(
				gateOf(`**Gated until:** 2026-09-01 ${sep} chase #2 due`, BOTH_24),
			).toMatchObject({ iso: "2026-09-01", reason: "chase #2 due" });
	});

	it("keeps the date whole when there is no reason at all", () => {
		expect(gateOf("**Gated until:** 2026-09-01", BOTH_24)).toMatchObject({
			iso: "2026-09-01",
			reason: null,
		});
	});

	it("carries the whole tail back when the date is unreadable", () => {
		expect(gateOf("**Gated until:** next Tuesday — soon", BOTH_24)).toEqual({
			malformed: true,
			raw: "next Tuesday — soon",
			reason: null,
		});
	});

	it("reads the tail less its outer blanks, and a tail of blanks alone as malformed", () => {
		expect(
			gateOf("**Gated until:** \t 2026-09-01 — x y \t", BOTH_24),
		).toMatchObject({ iso: "2026-09-01", reason: "x y" });
		expect(gateOf("**Gated until:** \t ", BOTH_24)).toEqual({
			malformed: true,
			raw: " ",
			reason: null,
		});
	});

	it("rejects a well-shaped date that is not a real day, recording it as raw", () => {
		expect(gateOf("**Gated until:** 2026-02-30 — typo", BOTH_24)).toMatchObject(
			{ malformed: true, raw: "2026-02-30" },
		);
	});

	it("skips a marker quoted inside a fenced code block (#612)", () => {
		const body = "```\n**Gated until:** 2020-01-01 — x\n```";
		expect(gateOf(body, BOTH_24)).toBeNull();
	});

	it("still reads a real marker that follows a fenced example", () => {
		const body = [
			"```",
			"**Gated until:** 2020-01-01 — example",
			"```",
			"**Gated until:** 2026-09-01 — the real one",
		].join("\n");
		expect(gateOf(body, BOTH_24)).toMatchObject({
			iso: "2026-09-01",
			reason: "the real one",
		});
	});
});

describe("gateOnOf — the data-condition marker", () => {
	it("returns null where the body carries no marker", () => {
		expect(gateOnOf("no marker here")).toBeNull();
	});

	it("reads a condition, a command and an abort clause", () => {
		expect(
			gateOnOf(
				"**Gated on:** the cohort has cleared 21 days — check: `python3 scan.py` — abandon if: the label stops being applied",
			),
		).toEqual({
			condition: "the cohort has cleared 21 days",
			command: "`python3 scan.py`",
			abandonIf: "the label stops being applied",
		});
	});

	it("reads a condition with no command at all, which is valid", () => {
		expect(
			gateOnOf(
				"**Gated on:** an `opusplan` session has happened — abandon if: the mode is retired",
			),
		).toEqual({
			condition: "an `opusplan` session has happened",
			command: null,
			abandonIf: "the mode is retired",
		});
	});

	it("carries the whole tail back when the abort clause is missing", () => {
		expect(
			gateOnOf("**Gated on:** enough samples exist — check: `npm run count`"),
		).toEqual({
			malformed: true,
			raw: "enough samples exist — check: `npm run count`",
			reason: "no `— abandon if:`",
		});
	});

	it("is malformed when nothing follows the marker at all", () => {
		expect(gateOnOf("**Gated on:**")).toEqual({
			malformed: true,
			raw: "",
			reason: "no `— abandon if:`",
		});
	});

	it("is malformed when the abort clause is announced but left empty", () => {
		expect(gateOnOf("**Gated on:** enough samples — abandon if:")).toEqual({
			malformed: true,
			raw: "enough samples — abandon if:",
			reason: "empty `abandon if:` clause",
		});
	});

	it("ignores a marker that is not at the head of its own line", () => {
		expect(
			gateOnOf("write it as **Gated on:** x — abandon if: y, like so"),
		).toBeNull();
	});

	it("tolerates up to three spaces of indent and no more", () => {
		const line = "**Gated on:** c — abandon if: a";
		expect(gateOnOf(`   ${line}`)).toMatchObject({ condition: "c" });
		expect(gateOnOf(`    ${line}`)).toBeNull();
	});

	it("keeps a condition containing em dashes whole", () => {
		expect(
			gateOnOf(
				"**Gated on:** eleven tickets — all of them, control included — have matured — check: `scan.py` — abandon if: the cohort freezes",
			),
		).toEqual({
			condition:
				"eleven tickets — all of them, control included — have matured",
			command: "`scan.py`",
			abandonIf: "the cohort freezes",
		});
	});

	it("takes the segment separator as an em dash, en dash or hyphen", () => {
		for (const sep of ["—", "–", "-"])
			expect(
				gateOnOf(`**Gated on:** c ${sep} check: cmd ${sep} abandon if: a`),
			).toEqual({ condition: "c", command: "cmd", abandonIf: "a" });
	});

	it("is malformed where the condition holds a second `— check: `", () => {
		const raw =
			"rerun — check: the corpus first — then confirm n > 30 — check: `scan.py` — abandon if: the label is retired";
		expect(gateOnOf(`**Gated on:** ${raw}`)).toEqual({
			malformed: true,
			raw,
			reason: "more than one `— check:`",
		});
	});

	it("is malformed where the tail holds a second `— abandon if: `", () => {
		const raw =
			"hold until we know — abandon if: unclear — check: cmd — abandon if: retired";
		expect(gateOnOf(`**Gated on:** ${raw}`)).toEqual({
			malformed: true,
			raw,
			reason: "more than one `— abandon if:`",
		});
	});

	it("is malformed where the condition is empty", () => {
		const raw = "— abandon if: it lapses";
		expect(gateOnOf(`**Gated on:** ${raw}`)).toEqual({
			malformed: true,
			raw,
			reason: "empty condition",
		});
	});

	it("skips a marker quoted inside a fenced code block", () => {
		const body = [
			"See the shape:",
			"```",
			"**Gated on:** rerun — check: the corpus first — then confirm n > 30 — abandon if: the label is retired",
			"```",
			"No live gate on this issue.",
		].join("\n");
		expect(gateOnOf(body)).toBeNull();
	});

	it("still reads a real marker that follows a fenced example", () => {
		const body = [
			"```",
			"**Gated on:** example — check: cmd — abandon if: a",
			"```",
			"**Gated on:** the real one — abandon if: it lapses",
		].join("\n");
		expect(gateOnOf(body)).toEqual({
			condition: "the real one",
			command: null,
			abandonIf: "it lapses",
		});
	});
});

describe("resolveGate — the shared reading of the pair", () => {
	it("holds on an active date gate alone", () => {
		expect(
			resolveGate("**Gated until:** 2026-08-26 — x", WITA_25_UTC_24),
		).toMatchObject({ conflict: false, gateHolds: true, gateOnHolds: false });
	});

	it("does not hold on a lapsed date gate", () => {
		expect(
			resolveGate("**Gated until:** 2026-08-24 — x", BOTH_24),
		).toMatchObject({ conflict: false, gateHolds: false, gateOnHolds: false });
	});

	it("holds on a well-formed condition gate alone", () => {
		expect(
			resolveGate("**Gated on:** c — abandon if: a", BOTH_24),
		).toMatchObject({ conflict: false, gateHolds: false, gateOnHolds: true });
	});

	it("does not hold on a malformed condition gate", () => {
		expect(resolveGate("**Gated on:** c", BOTH_24)).toMatchObject({
			conflict: false,
			gateHolds: false,
			gateOnHolds: false,
		});
	});

	it("holds neither where a body carries both markers", () => {
		const body =
			"**Gated until:** 2026-08-26 — x\n\n**Gated on:** c — abandon if: a";
		expect(resolveGate(body, WITA_25_UTC_24)).toMatchObject({
			conflict: true,
			gateHolds: false,
			gateOnHolds: false,
		});
	});

	it("forwards its clock to the date gate, the same as gateOf", () => {
		expect(
			resolveGate("**Gated until:** 2026-08-24 — x", BOTH_24).gate,
		).toEqual(gateOf("**Gated until:** 2026-08-24 — x", BOTH_24));
	});

	it("holds the same with or without a basis, which it only reports", () => {
		const until = "**Gated until:** 2026-08-26 — x";
		const on = "**Gated on:** c — abandon if: a";
		const basis = "\n**Gate basis:**  weekly export ";
		const held = (body: string) => {
			const { gateHolds, gateOnHolds } = resolveGate(body, WITA_25_UTC_24);
			return { gateHolds, gateOnHolds };
		};
		expect(held(until + basis)).toEqual(held(until));
		expect(held(on + basis)).toEqual(held(on));
		expect(resolveGate(until + basis, WITA_25_UTC_24).basis).toBe(
			"weekly export",
		);
		expect(resolveGate(until, WITA_25_UTC_24).basis).toBeNull();
	});

	it("holds neither where the body carries no marker at all", () => {
		expect(resolveGate("no marker here", BOTH_24)).toMatchObject({
			conflict: false,
			gateHolds: false,
			gateOnHolds: false,
		});
	});
});

const faultTexts = (body: string, own?: number): string[] =>
	basisFaults(body, own).map((f: { text: string }) => f.text);

describe("basisFaults — a wait with nothing behind it (#672)", () => {
	it("names a gate line and each prose wait where no basis is written", () => {
		expect(
			faultTexts(
				"**Gated on:** census lands — abandon if: never\nre-run it after a week live",
			),
		).toEqual([
			"**Gated on:** census lands — abandon if: never",
			"after a week",
		]);
		expect(faultTexts("Re-measure about two weeks after the reword")).toEqual([
			"two weeks after",
		]);
		expect(
			faultTexts("run it a day after the fix, or four weeks later"),
		).toEqual(["a day after", "four weeks later"]);
	});

	it("is empty once a basis is written anywhere in the body", () => {
		expect(
			faultTexts(
				"**Gated until:** 2026-09-29 — a day\n**Gate basis:** counters live 24 hours (#616)",
			),
		).toEqual([]);
	});

	it("ignores measurement windows, fenced blocks and inline code", () => {
		for (const body of [
			"80 asks in 30 days",
			"```\n**Gated until:** 2026-10-05\nafter a week\n```",
			"the phrase `after a week` is an example",
		])
			expect(faultTexts(body)).toEqual([]);
	});

	it("reads a double-backtick span and one across a line break as code (#4973)", () => {
		for (const body of [
			"the phrase ``after a week`` is an example",
			"the phrase ``a `tick` after a week`` is an example",
			"the phrase `quoted over\nafter a week` is an example",
			"> a quote `quoted over\n> after a week` is an example",
		])
			expect(faultTexts(body)).toEqual([]);
	});

	it("still names a wait outside every span (#4973)", () => {
		for (const body of [
			"a `span` here, then re-run after a week",
			"a ``span`` here, then re-run after a week",
			"an unpaired ` tick, then re-run after a week",
			"a `span left open\n\nre-run after a week` in the next paragraph",
			"- an item `left open\n- re-run after a week, the next item",
			"an escaped \\`, then re-run after a week`",
			"# A heading `left open\nre-run after a week` below it",
			"## A heading `left open, re-run after a week\nnext` line",
			"A title `left open\n=====\nre-run after a week` below it",
			"`a closer after a backslash \\`after a week",
		])
			expect(faultTexts(body)).toEqual(["after a week"]);
	});
});

describe("basisFaults — each window its basis names (#823)", () => {
	const gate816 =
		"**Gated on:** the repo is created — abandon if: 7 days pass after the repo is created";

	it("prints the basis template from its span", () => {
		const body = `${gate816}\n**Gate basis:**\n**Gate basis:** 3 days`;
		expect(basisRefusal(basisFaults(body))).toContain(
			`§Gating an issue. ${readRuleText("gate-basis-line")}`,
		);
	});

	it("names the window, not a missing basis, where the first basis is empty", () => {
		const body = `${gate816}\n**Gate basis:**\n**Gate basis:** 3 days`;
		expect(basisRefusal(basisFaults(body))).toContain(
			"a window the `**Gate basis:**` line does not name",
		);
	});

	it("refuses a gate whose abandon clause carries a window the basis omits", () => {
		const body = `${gate816}, or 3 days pass with no reply\n**Gate basis:** the vendor answers in 3 days (#790)`;
		const faults = basisFaults(body);
		expect(faults).toEqual([{ kind: "unnamed-window", text: "7 days" }]);
		const refusal = basisRefusal(faults);
		expect(refusal).toContain('"7 days", a window the `**Gate basis:**` line');
		expect(refusal).toContain(
			"a model reading also asks which sentences make work wait",
		);
	});

	it("passes a basis naming every window, by length rather than spelling", () => {
		expect(
			faultTexts(
				`${gate816}\n**Gate basis:** a week: the 3-day reply window, doubled and rounded up (#790)`,
			),
		).toEqual([]);
		expect(
			faultTexts(
				"wait two weeks after launch\n**Gate basis:** traffic stabilises within 14 days (#12)",
			),
		).toEqual([]);
	});

	it("checks prose waits and every gate line, but not a window in inline code", () => {
		expect(
			faultTexts(
				"**Gated until:** 2026-10-09 — 5 days after the fix\nre-run it four weeks later\n**Gate basis:** the fix soaks 5 days (#12)",
			),
		).toEqual(["four weeks"]);
		expect(
			faultTexts(
				"**Gated on:** x — check: `grep '2 days'` — abandon if: never\n**Gate basis:** none needed",
			),
		).toEqual([]);
	});

	it("reads no window in a frequency or a check: command", () => {
		expect(
			faultTexts(
				"**Gated on:** the cron has run once a day — check: gh run list --created 2 days — abandon if: never\n**Gate basis:** n/a",
			),
		).toEqual([]);
	});

	it("catches a word between the window and 'after' as a prose wait", () => {
		expect(faultTexts("abandon it once 7 days pass after creation")).toEqual([
			"7 days pass after",
		]);
		for (const body of [
			"within 30 days and after launch",
			"We spent two weeks right after launch",
		])
			expect(faultTexts(body)).toEqual([]);
	});
});

describe("basisFaults — the wordings the #4929 audit found escaping (#4946)", () => {
	const fault = (body: string) => faultTexts(body);

	it("reads an hour window as a wait and as a window, `24 h` the length of a day", () => {
		expect(fault("re-measure once it has run 8 hours on 585143e")).toEqual([
			"has run 8 hours",
		]);
		expect(fault("24 h have run since 14a8534be")).toEqual([
			"24 h have run since",
		]);
		const gate =
			"**Gated on:** 24 h have run since 14a8534be — abandon if: it is reverted";
		expect(fault(`${gate}\n**Gate basis:** #12 ruled a day`)).toEqual([]);
		expect(fault(`${gate}\n**Gate basis:** #12 ruled 3 days`)).toEqual([
			"24 h",
		]);
		expect(
			fault(
				"**Gated on:** 24 hrs of data — abandon if: never\n**Gate basis:** #12 ruled 3 days",
			),
		).toEqual(["24 hrs"]);
	});

	it("still reads every wait the reading before #4949 read", () => {
		for (const [body, wait] of [
			["Check in 7 days after launch.", "7 days after"],
			["Wait 3-4 days after launch.", "4 days after"],
			["past 2 days after the fix", "2 days after"],
		])
			expect(fault(body)).toEqual([wait]);
		expect(
			fault(
				"**Gated on:** 3-4 hours of data — abandon if: never\n**Gate basis:** #12 ruled a week",
			),
		).toEqual(["4 hours"]);
	});

	it("reads a determiner or an ordinal as a count of one", () => {
		for (const [body, wait] of [
			["count them over the week after #4807 landed", "the week after"],
			["over the first week after the build", "the first week after"],
			["read it the next day after the fix", "the next day after"],
			["over the first full day after landing", "the first full day after"],
			["flips if week one shows the cap spent", "week one"],
			["flips if week 1 shows the cap spent", "week 1"],
		])
			expect(fault(body)).toEqual([wait]);
		expect(fault("Ship it the day after the merge.")).toEqual([]);
		expect(
			fault(
				"count them over the week after it lands\n**Gate basis:** #12 ruled 3 days",
			),
		).toEqual(["the week"]);
		expect(
			fault(
				"count them over the week after it lands\n**Gate basis:** #12 ruled 7 days",
			),
		).toEqual([]);
	});

	it("reads through a modifier between the count and the unit", () => {
		expect(fault("the first retro 7 or more days after the fix lands")).toEqual(
			["7 or more days after"],
		);
		expect(
			fault(
				"**Gated on:** 7 consecutive UTC days after the later landing each hold 48 hours — abandon if: never\n**Gate basis:** #2821 ruled it",
			),
		).toEqual(["7 consecutive UTC days", "48 hours"]);
	});

	it("reads a wait counted from an event", () => {
		for (const [body, wait] of [
			["sessions on 3 days since that pin landed", "3 days since"],
			["seven days have passed since the fix", "seven days have passed since"],
			["3 days has run since the fix", "3 days has run since"],
			[
				"24 h of suite-queue logs have accrued since #3864 closed",
				"24 h of suite-queue logs have accrued since",
			],
		])
			expect(fault(body)).toEqual([wait]);
	});

	it("reads accumulated running time", () => {
		expect(fault("once the test has run a week in all three repos")).toEqual([
			"has run a week",
		]);
		expect(fault("it reads a full day of drops")).toEqual(["a full day of"]);
	});

	it("reads a hyphen window before a wait noun, with no 'after'", () => {
		for (const [body, wait] of [
			["gated on a 7-day post-rollout reading", "7-day post-rollout reading"],
			["start its 14-day trial", "14-day trial"],
			["a one-week soak", "one-week soak"],
			[
				"the body sets a one-week measurement window",
				"one-week measurement window",
			],
		])
			expect(fault(body)).toEqual([wait]);
	});

	it("reads a determiner window before 'window' or 'of <noun>', then 'after'", () => {
		expect(fault("the 24 h window after cutover has closed")).toEqual([
			"the 24 h window after",
		]);
		expect(
			fault(
				"**Gated until:** 2026-10-31 — the week of memwatch after #2741's archive landed\n**Gate basis:** #12 ruled 3 days",
			),
		).toEqual(["the week"]);
	});

	it("still reads the controls", () => {
		expect(fault("a week after landing")).toEqual(["a week after"]);
		expect(fault("7 days pass after the repo is created")).toEqual([
			"7 days pass after",
		]);
	});

	it("leaves a measurement span, a frequency and a quoted wording alone", () => {
		for (const body of [
			"80 asks in 30 days",
			"over the last 24 hours",
			"the cron runs once a day",
			"it polls every 2 hours after boot",
			"the wording `the week after` is an example",
			"```\n24 h have run since\n```",
			"away mode ran 3-4 hours after his return",
			"two workers spun for ~7.5 h after their session ended",
			"earlier reviews were answered 20 min to 6 h after filing",
			"about 4.5 suite-min in 7 h after #1216",
			"it fails only after 14 h with no push",
			"flag it at once rather than after 24 hours",
			"the founder learned of it about 3.5 hours later",
			"ci.yml still runs it, up to ~12 hours from now",
			"its 24-hour window waits on an mtime",
			"every seat's week and 5-hour readings",
			"the 7-day status window stays as recorded",
			"a 4-week baseline window",
			"177 candidates in a normal 2-day window",
			"re-running the count over a later 30-day window",
			"232.4 h session-blocked in its 7.15-day window",
			"drives the issue past 2 days since its first launch",
			"two suites have run 2 h beside it",
			"the ledger holds it for the full hour after the triage launch",
		])
			expect(fault(body)).toEqual([]);
	});
});

describe("basisFaults — the warrant a basis carries (#4946)", () => {
	const week = "**Gated until:** 2099-01-01 — a week after it lands";
	const warrantFaults = (basis: string, own?: number) =>
		basisFaults(`${week}\n**Gate basis:** a week. ${basis}`, own)
			.filter((f: { kind: string }) => f.kind === "no-warrant")
			.map((f: { text: string }) => f.text.replace(/^a week\. /, ""));

	const stands = {
		"#4865 now":
			"before #4807, 27 of 449 lander attempts (6.0%, 5–10 Nov, #4855) were STALE-PROSE refusals. With 0 such refusals in 150 attempts, the 95% upper bound on the remaining rate is 3/150 = 2% (rule of three), a third of the baseline.",
		"#3432":
			'15 commits is #1556 Q4 (A)\'s "about 15", made exact by spec #1612 §The re-measure trigger (`THRESHOLD` in `scripts/report-remeasure-due.js`); no date fits, since no mantahostels card carries one for its RLS, money or reward-code code (#3431).',
		"#2827":
			"#2821 (the verifying figure) ruled each step gets its own 7-day reading, from the UTC day after it lands, on days of at least 48 active session-hours; fewer days or thinner days fall under that ruling's floor.",
		"#4781":
			"the 20 runs and the 0 to 20 load spread are this ticket's own data floor from #4757; `load1AtStart` first landed in 6e5453ba4 on 9 Nov, at about 6 whole or half-suite runs a day, so nothing sooner than several days of runs can meet it.",
		"#4862":
			"#4791's own gate: a day of the reclaimer's log ends 2026-11-11 08:26 +08 (00:26 UTC); nothing sooner keeps the two trials apart",
		"#4893":
			"the 10 Nov 2026 baseline on #4884 was read over a 24 h window to 06:42 UTC, so the comparison needs the same 24 h shape, all of it on 7.0; nothing shorter matches the baseline.",
	};
	const falls = {
		"#4865 first":
			"#4807 (the stale-registry-row fix) landed on `main` at fc92c9f15 on 2026-11-10 05:13 UTC; the body sets a one-week measurement window, and nothing sooner covers a full week of lander runs.",
		"#4530":
			"the carry reached `main` at 2026-11-06T02:38:12Z (queue log `land` event for `queue/implement-4514-152aad` at `4d74950a9`), and the ticket's window is the 7 days after that; no shorter window answers its question.",
		"#2649 gate":
			"the acceptance's one-week window, opened by #2741's landing because rotation deleted trimmed blocks before it; nothing sooner holds a week of blocks.",
		"#3803":
			"the no-wait try began 27 Oct 16:06 UTC (#3278), so a week of tries ends 3 Nov 16:06 UTC; the first full day after that is 4 Nov, and nothing sooner holds a week.",
		"#3806":
			"the fourth acceptance criterion sets the 24 h; the markers and exit lines show the change live from its commit on this checkout, so nothing sooner gives the window it names.",
		"#4850 first":
			"a week of minutes covers every weekday load pattern on Windows. The 24 h sample above has only 91 heavy-paging minutes, too few to set a line.",
		"#4852 first, as #4929 quotes it":
			"a week takes in weekday and weekend load, and nothing shorter separates a workday spike from the baseline.",
	};

	it.each(Object.entries(stands))("passes %s's basis", (_issue, basis) => {
		expect(warrantFaults(basis)).toEqual([]);
	});

	it.each(Object.entries(falls))("refuses %s's basis", (_issue, basis) => {
		expect(warrantFaults(basis)).toEqual([basis]);
	});

	it("passes a count derivation: a baseline, a bound, the count that results and a source", () => {
		const derived =
			"baseline 27/449 attempts (6.0%, `jq -s length .queue-log.jsonl`); pass = 0 refusals in 69 attempts";
		expect(warrantFaults(derived)).toEqual([]);
		for (const short of [
			"baseline 27/449 attempts (6.0%); pass = 0 refusals in 69 attempts",
			"baseline 27/449 attempts (`jq`); pass = 0 refusals in 69 attempts",
			"baseline 27/449 attempts (6.0%, `jq`), so 449 attempts again",
			"7 days; baseline 27/449 (6.0%), `jq`",
			"baseline 27/449 attempts (6.0%, `jq`) measured on 10 Nov",
			"baseline 27/449 attempts (6.0%, `jq`), read in Nov 2026 at 16:06 UTC",
			"baseline 27/449 attempts (6.0%, `jq`); pass = 0 refusals",
			"baseline 27/449 attempts (6.0%), 69 attempts, see https://example.com/log.txt",
		])
			expect(warrantFaults(short)).toEqual([short]);
	});

	it("passes a named cycle with a measured figure and a source", () => {
		expect(
			warrantFaults(
				"the weekly export: 4 of 28 days carry it (`scripts/export-log.js`)",
			),
		).toEqual([]);
		expect(
			warrantFaults(
				"one daily work cycle, at about 490 blocks a day (d8731ae6b)",
			),
		).toEqual([]);
		const bare = "one daily work cycle (d8731ae6b)";
		expect(warrantFaults(bare)).toEqual([bare]);
	});

	it("takes the body's own number as no warrant and no source", () => {
		const own =
			"#4253 asks for 24 h of live work after cutover; #4248 (the cutover) closed 2026-11-05T02:04:59Z, so the reading cannot be taken before 2026-11-06T02:05Z.";
		expect(warrantFaults(own)).toEqual([]);
		expect(warrantFaults(own, 4253)).toEqual([own]);
		expect(
			warrantFaults("lucmoseley/mantahostels#4253 ruled it", 4253),
		).toEqual([]);
		const selfSourced = "baseline 27/449 (6.0%, #77); pass = 0 in 69 attempts";
		expect(warrantFaults(selfSourced, 77)).toEqual([selfSourced]);
	});

	it("takes an issue named only as the event the window starts from as no warrant", () => {
		for (const anchored of [
			"#12 landed on 5 Nov, and the body asks for a week",
			"the week after #12",
			"it went live on 5 Nov (#12)",
		])
			expect(warrantFaults(anchored)).toEqual([anchored]);
		expect(warrantFaults("#12 ruled 7 days after the change lands")).toEqual(
			[],
		);
	});

	it("reads a count derivation that also cites issues as a count warrant, before any issue warrant (#5007)", () => {
		const trace: FollowRecord[] = [];
		const follow: Follow = { tracker: "o/r", issues: new Map(), trace };
		for (const n of ["4961", "4967", "4972", "4852"] as const) {
			const { body } = MEASURED[n];
			expect(
				basisFaults(body, Number(n), follow).map((f) => f.kind),
				n,
			).toEqual(n === "4972" ? ["early-lapse"] : []);
		}
		expect(trace).toEqual([]);
	});

	it("owes no warrant on an event-only gate", () => {
		expect(
			basisFaults(
				"**Gated on:** it lands — check: `true` — abandon if: it is dropped\n**Gate basis:** the landing sets it",
			),
		).toEqual([]);
	});

	it("refuses naming the basis and the template", () => {
		const refusal = basisRefusal(
			basisFaults(`${week}\n**Gate basis:** the body sets a week`),
		);
		expect(refusal).toContain(
			'the basis "the body sets a week", which carries no warrant. Every gate line',
		);
		expect(refusal).toContain(
			`§Gating an issue. ${readRuleText("gate-basis-line")}`,
		);
		expect(refusal.split("The line's template:")).toHaveLength(2);
	});
});

describe("basisFaults — a window its own figures do not give (#5406)", () => {
	const gate = (n: number) =>
		`**Gated on:** ${n} VM boots with no leap — check: \`echo unmet\` — abandon if: the machine leaves WSL2`;
	const basis = (n: number) =>
		`**Gate basis:** the leap rate is below the baseline's; baseline 3/30 VM boots (10.0%, #4081); target the baseline point; 95% one-sided, one-sided Fisher; pass = 0 leaps in n = ${n} boots (about ${Math.round(n / 1.5)} days at 1.5 boots a day); fail at the first leap`;
	const body = (n: number) => `${gate(n)}\n${basis(n)}`;
	const mismatches = (text: string, before: string | undefined) =>
		faultsAdded(wordedBasisFaults(text), { body: text, before }).filter(
			(f: { kind: string }) => f.kind === "window-mismatch",
		);

	it("passes a basis whose stated n its figures give", () => {
		expect(mismatches(body(50), undefined)).toEqual([]);
	});

	it("refuses one whose stated n differs, naming the computed n", () => {
		const [f] = mismatches(body(107), undefined);
		expect(f).toMatchObject({
			recomputed: { stated: "107", computed: "50" },
		});
		expect(basisRefusal([f])).toContain(
			"it states n = 107, where one-sided Fisher, baseline 3/30 at 95% one-sided gives n = 50",
		);
	});

	it("holds an old mismatch an edit leaves untouched, and judges it on a re-gate", () => {
		expect(mismatches(`${body(107)}\nA note.`, body(107))).toEqual([]);
		expect(
			mismatches(body(107).replace("107 VM", "108 VM"), body(107)),
		).toHaveLength(1);
	});
});

describe("basisFaults — a date gate that lapses before its own moment (#6365)", () => {
	const basis =
		"**Gate basis:** the deny verdict's 24-hour window, counted from its record (#6222)";
	const lapses = (text: string, before?: string) =>
		faultsAdded(wordedBasisFaults(text), { body: text, before }).filter(
			(f: { kind: string }) => f.kind === "early-lapse",
		);
	const gate = (until: string, words: string) =>
		lapses(`**Gated until:** ${until} — x\n**Gate basis:** ${words} (#6222)`);

	it("refuses a date whose WITA start falls before the UTC moment its reason names, naming the date that holds", () => {
		const body = `**Gated until:** 2026-12-03 — the window ends at 2026-12-02T22:01:18Z\n${basis}`;
		const [f] = lapses(body);
		expect(f).toMatchObject({
			lapse: { moment: "2026-12-02T22:01:18Z", holds: "2026-12-04" },
		});
		expect(basisRefusal([f])).toContain(
			"the date that holds is no earlier than 2026-12-04",
		);
	});

	it("reads a moment in the basis line, and one with an offset", () => {
		const body =
			"**Gated until:** 2026-12-03 — x\n**Gate basis:** ends 2026-12-02T23:00:00+08:00, 24h after the record (#6222)";
		expect(lapses(body)).toHaveLength(0);
		const late = body.replace("02T23:00:00+08:00", "03T09:00:00+08:00");
		expect(lapses(late)[0]).toMatchObject({ lapse: { holds: "2026-12-04" } });
	});

	it.each([
		"2026-12-02 22:01Z",
		"2026-12-02T22:01 UTC",
		"2026-12-02T22:01+0000",
		"2026-12-03T06:01:18+08:00",
		"2026-12-03T06:01 UTC+8",
		"2026-12-03T06:01 WITA",
	])("reads the moment written as %s", (moment) => {
		expect(
			lapses(`**Gated until:** 2026-12-03 — ends ${moment}\n${basis}`)[0],
		).toMatchObject({ lapse: { moment, holds: "2026-12-04" } });
	});

	it("reads a UTC offset as part of the moment, not as bare UTC", () => {
		expect(
			lapses(
				`**Gated until:** 2026-12-03 — ends 2026-12-02T22:01 UTC+8\n${basis}`,
			),
		).toEqual([]);
		expect(
			lapses(
				`**Gated until:** 2026-12-03 — ends 2026-12-02T22:01 UTC-05:00\n${basis}`,
			)[0],
		).toMatchObject({ lapse: { holds: "2026-12-04" } });
	});

	it("leaves a moment with no zone unread, since its day is ambiguous", () => {
		expect(
			lapses(
				`**Gated until:** 2026-12-03 — ends 2026-12-02T22:01:18\n${basis}`,
			),
		).toEqual([]);
	});

	it("passes a date that holds past the moment, and a moment on the WITA midnight", () => {
		expect(
			lapses(
				`**Gated until:** 2026-12-04 — the window ends at 2026-12-02T22:01:18Z\n${basis}`,
			),
		).toEqual([]);
		expect(
			lapses(
				`**Gated until:** 2026-12-03 — ends 2026-12-02T16:00:00Z\n${basis}`,
			),
		).toEqual([]);
	});

	it("flags it with no basis line too, and ignores a moment in a code span", () => {
		expect(
			lapses("**Gated until:** 2026-12-03 — ends 2026-12-02T22:01:18Z"),
		).toHaveLength(1);
		expect(
			lapses(
				`**Gated until:** 2026-12-03 — ends \`2026-12-02T22:01:18Z\`\n${basis}`,
			),
		).toEqual([]);
	});

	it("catches the measured #4530 gate, whose week ended at 02:38Z on its date", () => {
		expect(lapses(MEASURED["4530-gated"].body)[0]).toMatchObject({
			lapse: { moment: "2026-11-13T02:38Z", holds: "2026-11-14" },
		});
	});

	it("adds a window to the moment it opens from, and names the date past its end (#6446)", () => {
		const body =
			"**Gated until:** 2026-12-04 — x\n**Gate basis:** 24h from the record at 2026-12-03T17:00Z (#6222)";
		const [f] = lapses(body);
		expect(f).toMatchObject({
			lapse: {
				moment: "24h from the record at 2026-12-03T17:00Z",
				ends: "2026-12-04T17:00Z",
				holds: "2026-12-06",
			},
		});
		expect(basisRefusal([f])).toContain(
			"which ends 2026-12-04T17:00Z; the date that holds is no earlier than 2026-12-06",
		);
		expect(lapses(body.replace("2026-12-04 — x", "2026-12-06 — x"))).toEqual(
			[],
		);
	});

	it("catches a window opened before the date's WITA start that runs past it (#6446)", () => {
		expect(
			gate("2026-12-03", "a 48-hour soak starting 2026-12-02T10:00Z")[0],
		).toMatchObject({
			lapse: { ends: "2026-12-04T10:00Z", holds: "2026-12-05" },
		});
		expect(
			gate("2026-12-03", "from 2026-12-02T10:00Z for 2 days")[0],
		).toMatchObject({
			lapse: { moment: "2026-12-02T10:00Z for 2 days", holds: "2026-12-05" },
		});
		expect(
			gate("2026-12-03", "the week after 2026-12-01T00:00Z")[0],
		).toMatchObject({
			lapse: { ends: "2026-12-08T00:00Z", holds: "2026-12-09" },
		});
		expect(
			gate("2026-12-03", "the 2 months since 2026-10-15T00:00Z")[0],
		).toMatchObject({
			lapse: { ends: "2026-12-15T00:00Z", holds: "2026-12-16" },
		});
		expect(gate("2026-12-03", "24h from 2026-12-01T10:00Z")).toEqual([]);
	});

	it("clamps a month window to the last day of the month it ends in (#6446)", () => {
		expect(
			gate("2027-02-28", "a month from 2027-01-31T10:00Z")[0],
		).toMatchObject({
			lapse: { ends: "2027-02-28T10:00Z", holds: "2027-03-01" },
		});
		expect(gate("2027-03-01", "a month from 2027-01-31T10:00Z")).toEqual([]);
	});

	it.each([
		"24h from the record posted by the bot at 2026-12-03T10:00Z",
		"24h from the end of the freeze at 2026-12-03T10:00Z",
		"24h after the end-to-end run at 2026-12-03T10:00Z",
		"24h after the pass-through test at 2026-12-03T10:00Z",
		"24h after the freeze lapsed at 2026-12-03T10:00Z",
		"24h after the trial expired at 2026-12-03T10:00Z",
		"24h after the quota runs out at 2026-12-03T10:00Z",
		"24h after the outage ended at 2026-12-03T10:00Z",
		"24h after the record ends at or after 2026-12-03T10:00Z",
		"24h after the rollout ran until done at 2026-12-03T10:00Z",
		"24h after the outage (ended 2026-12-03T10:00Z)",
		"24h after the outage began and ended at 2026-12-03T10:00Z",
		"24h after the lease lapsed and closed at 2026-12-03T10:00Z",
		"24h after the record posted to the channel at 2026-12-03T10:00Z",
	])("reads %s as the start of its window (#6446)", (words) => {
		expect(gate("2026-12-04", words)[0]).toMatchObject({
			lapse: { ends: "2026-12-04T10:00Z", holds: "2026-12-05" },
		});
	});

	it.each([
		"24h after the record, ending 2026-12-02T10:00Z",
		"24h after the deploy, until 2026-12-02T10:00Z",
		"24h after the record; seen 2026-12-02T10:00Z",
		"24h after the record ends by 2026-12-02T10:00Z",
		"24h after the deploy ending around 2026-12-02T10:00Z",
		"24h after the deploy until about 2026-12-02T10:00Z",
		"24h after the deploy till 2026-12-02T10:00Z",
		"24h after the deploy through 2026-12-02T10:00Z",
		"24h after the deploy before 2026-12-02T10:00Z",
		"24h after the deploy expiring on 2026-12-02T10:00Z",
		"24h after the deploy closing no later than 2026-12-02T10:00Z",
		"24h from the record (ends 2026-12-02T10:00Z)",
		"24h starts at the deploy and ends at 2026-12-02T10:00Z",
		"24h runs from the deploy and expires at 2026-12-02T10:00Z",
		"24h from the deploy then ends 2026-12-02T10:00Z",
		"24h from the deploy and runs out at 2026-12-02T10:00Z",
		"24h opens after the deploy and closes at 2026-12-02T10:00Z",
		"24h from the deploy to 2026-12-02T10:00Z",
		"24h from the deploy up to 2026-12-02T10:00Z",
		"24h from the deploy lapsing at 2026-12-02T10:00Z",
		"24h from the deploy until roughly 2026-12-02T10:00Z",
		"24h from the deploy until no earlier than 2026-12-02T10:00Z",
		"24h from the deploy until on or after 2026-12-02T10:00Z",
		"24h from the deploy until on or before 2026-12-02T10:00Z",
		"24h from the deploy (lapses 2026-12-02T10:00Z)",
		"24h from the deploy but expires at 2026-12-02T10:00Z",
		"24h from the deploy and lapses at 2026-12-02T10:00Z",
		"two 24h windows from the deploys run and end at 2026-12-02T10:00Z",
		"two 24h windows from the deploys then expire at 2026-12-02T10:00Z",
		"two 24h windows from the deploys and lapse at 2026-12-02T10:00Z",
		"two 24h windows from the deploys and close at 2026-12-02T10:00Z",
		"two 24h windows from the deploys and run out at 2026-12-02T10:00Z",
		"24h from the record ending in 2026-12-02T10:00Z",
		"24h before 2026-12-02T10:00Z",
		"24h from `2026-12-02T10:00Z`",
	])(
		"reads no window into %s, whose moment ends the window or stands apart from it (#6446)",
		(words) => {
			expect(gate("2026-12-03", words)).toEqual([]);
		},
	);

	it("holds one an edit leaves untouched", () => {
		const body = `**Gated until:** 2026-12-03 — ends 2026-12-02T22:01:18Z\n${basis}`;
		expect(lapses(`${body}\nA note.`, body)).toEqual([]);
	});
});

describe("gateRuleHandover — the gating rule at the moment of use (#823)", () => {
	const gateBlock = "**Gated until:** 2026-10-09 — x\n**Gate basis:** y";
	const rule = () => "RULE TEXT";

	it("hands over the rule where a write adds or changes a gate line", () => {
		expect(gateRuleHandover("", gateBlock, rule)).toContain("RULE TEXT");
		expect(
			gateRuleHandover(gateBlock, gateBlock.replace("10-09", "10-11"), rule),
		).toContain("RULE TEXT");
	});

	it("points at the document where the rule cannot be read", () => {
		const unreadable = () => {
			throw new Error("no fragment");
		};
		expect(gateRuleHandover("", gateBlock, unreadable)).toContain(
			"§Gating an issue before relying on this gate",
		);
	});

	it("hands over nothing where the write adds no gate line", () => {
		expect(gateRuleHandover("", "a plain body", rule)).toBeNull();
		expect(gateRuleHandover(gateBlock, `${gateBlock}\nnote`, rule)).toBeNull();
		expect(
			gateRuleHandover("", "```\n**Gated until:** 2026-10-09\n```", rule),
		).toBeNull();
	});
});

describe("isNewlyGated — a gate that is progress (#3301)", () => {
	const gateBlock = "**Gated until:** 2026-10-09 — x\n**Gate basis:** y";

	it("holds where the write gives an ungated body its first gate line", () => {
		expect(isNewlyGated("a plain body", gateBlock)).toBe(true);
		expect(isNewlyGated("", "**Gated on:** #12 closes")).toBe(true);
	});

	it("holds nowhere else: a reworded, removed or fenced line", () => {
		expect(isNewlyGated(gateBlock, gateBlock.replace("10-09", "10-11"))).toBe(
			false,
		);
		expect(isNewlyGated(gateBlock, "a plain body")).toBe(false);
		expect(isNewlyGated("", "```\n**Gated until:** 2026-10-09\n```")).toBe(
			false,
		);
	});
});

describe("secondMapVerdict — no second map while the first is unfilled (#717)", () => {
	const mapLabels = ["wayfinder:map", "takes:wayfinder"];
	const refusalOf = (verdict: ReturnType<typeof secondMapVerdict>) => {
		if (!verdict || !("refusal" in verdict))
			throw new Error("read no refusal where one was expected");
		return verdict.refusal;
	};
	const buildMap = (number: number, destination: string) => ({
		number,
		labels: [{ name: "wayfinder:map" }],
		body: `## Destination\n\n${destination}\n\n## Notes\n\nthe idea\n`,
	});

	it("refuses a map while an open map still reads the placeholder, naming it", () => {
		const refusal = refusalOf(
			secondMapVerdict(mapLabels, () => [
				buildMap(9, "Ship the booking flow."),
				buildMap(3, UNFILLED_DESTINATION),
			]),
		);
		expect(refusal).toContain("#3 is an open wayfinder map");
		expect(refusal).toContain("Fill #3 instead");
		expect(refusal).not.toContain("#9");
	});

	it("names every unfilled map, lowest first", () => {
		const refusal = refusalOf(
			secondMapVerdict(mapLabels, () => [
				buildMap(12, UNFILLED_DESTINATION),
				buildMap(4, UNFILLED_DESTINATION),
			]),
		);
		expect(refusal).toContain("#4, #12 are open wayfinder maps");
		expect(refusal).toContain("Fill #4 instead");
	});

	it("passes once every open map's Destination is filled, or there is none", () => {
		expect(
			secondMapVerdict(mapLabels, () => [
				buildMap(3, "Ship the booking flow."),
			]),
		).toBeNull();
		expect(secondMapVerdict(mapLabels, () => [])).toBeNull();
	});

	it("never reads the maps for a create that is not a map", () => {
		let calls = 0;
		const read = () => {
			calls++;
			return [buildMap(3, UNFILLED_DESTINATION)];
		};
		expect(secondMapVerdict(["takes:implement"], read)).toBeNull();
		expect(calls).toBe(0);
		secondMapVerdict(mapLabels, read);
		expect(calls).toBe(1);
	});

	it("returns an unreadable answer rather than a verdict", () => {
		expect(
			secondMapVerdict(mapLabels, () => {
				throw new Error("HTTP 502");
			}),
		).toEqual({ unreadable: expect.stringContaining("HTTP 502") });
		expect(secondMapVerdict(mapLabels, () => ({ message: "x" }))).toEqual({
			unreadable: expect.stringContaining("not a JSON array"),
		});
	});
});

describe("reading an open map's Destination", () => {
	const unfilled = (body: string) =>
		secondMapVerdict(["wayfinder:map"], () => [{ number: 3, body }]) !== null;

	it("reads the section to the next heading, trimmed, and tolerates CRLF", () => {
		expect(
			unfilled(
				`## Destination\r\n\r\n  ${UNFILLED_DESTINATION}  \r\n## Notes\r\ny`,
			),
		).toBe(true);
		expect(
			unfilled(`## Destination\n\n${UNFILLED_DESTINATION}\n### still x\n`),
		).toBe(false);
	});

	it("reads nothing where the body has no Destination heading", () => {
		expect(unfilled(`## Notes\n\n${UNFILLED_DESTINATION}`)).toBe(false);
	});
});

describe("basisFaults — a cited issue followed one hop (#5007)", () => {
	const Tracker = "lucmoseley/workflow-core-tracker";
	interface Fixture {
		state: string;
		body: string;
		comments: string[];
	}
	const fixtures = MEASURED as Record<string, Fixture>;
	const buildIssueOf = (f: Fixture) => ({
		state: f.state.toLowerCase(),
		texts: [f.body, ...f.comments],
	});
	const read = () =>
		new Map(
			Object.entries(fixtures)
				.filter(([n]) => /^\d+$/.test(n))
				.map(([n, f]) => [`${Tracker}#${n}`, buildIssueOf(f)]),
		);
	const judge = (
		body: string,
		own?: number,
		issues: Map<string, CitedIssue | null> = read(),
	) => {
		const trace: FollowRecord[] = [];
		const faults = basisFaults(body, own, { tracker: Tracker, issues, trace });
		return { faults, read: trace.flatMap((t) => t.cited.map((c) => c.key)) };
	};
	const reasons = (f: BasisFault[]) =>
		f.flatMap((x) => (x.kind === "no-warrant" ? x.cited : []));

	// #5007's measured table, each body as its issue wrote it.
	it.each([
		[
			"4961-rewritten",
			undefined,
			[{ ref: "#4951", reason: "no-own-warrant" }],
			1,
		],
		["4893", 4893, [{ ref: "#4884", reason: "no-basis" }], 1],
		[
			"2827",
			2827,
			["#2821", "#2826", "#2823", "#2824"].map((ref) => ({
				ref,
				reason: "no-basis",
			})),
			4,
		],
		["1836", 1836, [{ ref: "#1776", reason: "no-own-warrant" }], 1],
	])(
		"faults %s, naming each cited issue and its reason",
		(n, own, cited, reads) => {
			const r = judge(fixtures[n].body, own);
			expect(r.faults.map((f: { kind: string }) => f.kind)).toEqual([
				"no-warrant",
			]);
			expect(reasons(r.faults)).toEqual(cited);
			expect(r.read).toHaveLength(reads);
		},
	);

	it.each([
		["4961-filed", 4961, ["no-warrant"]],
		["4530-gated", 4530, ["no-warrant", "early-lapse"]],
	])("faults %s for no warrant, following nothing", (n, own, kinds) => {
		const r = judge(fixtures[n].body, own);
		expect(r.faults.map((f: { kind: string }) => f.kind)).toEqual(kinds);
		expect(reasons(r.faults)).toEqual([]);
		expect(r.read).toEqual([]);
	});

	it.each(["4961", "4791", "3432", "4781", "4967", "4972", "4852"])(
		"owes #%s no warrant, following nothing",
		(n) => {
			const r = judge(fixtures[n].body, Number(n));
			expect(r.faults.map((f: { kind: string }) => f.kind)).toEqual(
				n === "4972" ? ["early-lapse"] : [],
			);
			expect(r.read).toEqual([]);
		},
	);

	const week = "**Gated until:** 2099-01-01 — a week after it lands";
	const cites = (basis: string) => `${week}\n**Gate basis:** ${basis}`;
	const buildIssue = (...texts: string[]) => ({ state: "open", texts });
	const Count =
		"**Gate basis:** a week: baseline 27/449 attempts (6.0%, `jq`); pass = 0 refusals in 69 attempts a week";
	const at = (n: number, i: CitedIssue | null, repo = Tracker) =>
		new Map([[`${repo.toLowerCase()}#${n}`, i]]);

	it("stands on a cited basis naming the window with a count warrant, in the body or a comment", () => {
		expect(
			judge(cites("#12 set the week"), 1, at(12, buildIssue(Count))).faults,
		).toEqual([]);
		expect(
			judge(
				cites("#12 set the week"),
				1,
				at(12, buildIssue("Plain body.", Count)),
			).faults,
		).toEqual([]);
	});

	it("stands on a cited basis with a cycle warrant", () => {
		const cycle =
			"**Gate basis:** 7 days: the weekly export, 4 of 28 days carry it (`scripts/export-log.js`)";
		expect(
			judge(cites("#12 set a week"), 1, at(12, buildIssue(cycle))).faults,
		).toEqual([]);
	});

	it("faults a cited issue whose bases name another window, or carry no warrant of their own", () => {
		const other = Count.replace(/a week/g, "a day");
		expect(
			reasons(
				judge(cites("#12 set a week"), 1, at(12, buildIssue(other))).faults,
			),
		).toEqual([{ ref: "#12", reason: "no-window" }]);
		const onward = "**Gate basis:** #13 set a week";
		expect(
			reasons(
				judge(cites("#12 set a week"), 1, at(12, buildIssue(onward))).faults,
			),
		).toEqual([{ ref: "#12", reason: "no-own-warrant" }]);
	});

	it("stands where any one of a cited issue's bases stands, and any one cited issue", () => {
		const two = buildIssue("**Gate basis:** #13 set a week", Count);
		expect(judge(cites("#12 set a week"), 1, at(12, two)).faults).toEqual([]);
		const issues = new Map([
			[`${Tracker}#12`, buildIssue("no basis here")],
			[`${Tracker}#14`, buildIssue(Count)],
		]);
		expect(judge(cites("#12 and #14 set a week"), 1, issues).faults).toEqual(
			[],
		);
	});

	it("reads a closed issue as an open one, and counts no basis quoted in a fence or code span", () => {
		const closed = { state: "closed", texts: ["x"] };
		expect(
			reasons(judge(cites("#12 set a week"), 1, at(12, closed)).faults),
		).toEqual([{ ref: "#12", reason: "no-basis" }]);
		expect(
			reasons(
				judge(
					cites("#12 set a week"),
					1,
					at(12, buildIssue(`\`\`\`\n${Count}\n\`\`\``)),
				).faults,
			),
		).toEqual([{ ref: "#12", reason: "no-basis" }]);
		expect(
			reasons(
				judge(cites("#12 set a week"), 1, at(12, buildIssue(`\`${Count}\``)))
					.faults,
			),
		).toEqual([{ ref: "#12", reason: "no-basis" }]);
	});

	it("stands on a question round the cited issue holds, needing no basis there", () => {
		const round = cites("a week is #1556 Q4 (A)'s ruling");
		expect(judge(round, 1).faults).toEqual([]);
		const typo = cites("a week is #1556 Q9 (A)'s ruling");
		expect(reasons(judge(typo, 1).faults)).toEqual([
			{ ref: "#1556 Q9", reason: "no-round" },
		]);
		expect(
			reasons(judge(round, 1, at(1556, buildIssue("`**Q4**` quoted"))).faults),
		).toEqual([{ ref: "#1556 Q4", reason: "no-round" }]);
	});

	it("follows no event anchor and not the body's own number", () => {
		expect(
			judge(cites("#12 landed on 5 Nov, and the body asks for a week"), 1).read,
		).toEqual([]);
		expect(judge(cites("#77 ruled a week"), 77).read).toEqual([]);
	});

	it("reads `owner/name#N` in that repo and `name#N` under the tracker's owner", () => {
		expect(judge(cites("acme/lib#12 set a week"), 1, new Map()).read).toEqual([
			"acme/lib#12",
		]);
		expect(
			judge(cites("mantahostels#12 set a week"), 1, new Map()).read,
		).toEqual(["lucmoseley/mantahostels#12"]);
		expect(
			judge(cites("github.com/acme/lib#12 set a week"), 1, new Map()).read,
		).toEqual(["acme/lib#12"]);
		expect(
			judge(
				cites("acme/Lib#12 set a week"),
				1,
				at(12, buildIssue(Count), "acme/lib"),
			).faults,
		).toEqual([]);
	});

	it("judges a basis on its form where a cited issue went unread, and faults a number that is no issue as holding no basis", () => {
		expect(judge(cites("#12 set a week"), 1, new Map()).faults).toEqual([]);
		expect(
			reasons(judge(cites("#12 set a week"), 1, at(12, null)).faults),
		).toEqual([{ ref: "#12", reason: "no-basis" }]);
	});

	it("words each cited issue's reason in the refusal", () => {
		const text = basisRefusal(judge(fixtures["2827"].body, 2827).faults);
		expect(text).toContain(
			"(it cites #2821, which has no `**Gate basis:**` line; and #2826, which has no `**Gate basis:**` line;",
		);
		expect(
			basisRefusal(judge(fixtures["4961-rewritten"].body).faults),
		).toContain(
			'"7 days is the window #4951 set." (it cites #4951, whose basis naming its window carries no count or cycle warrant of its own), which carries no warrant',
		);
	});
});

describe("selfReviewRefusal (#5674)", () => {
	const reviewed = `${OVERRIDE_LINE}\n${REVIEWED_LINE}\n`;

	it("refuses a new override written with its own reviewed line", () => {
		expect(selfReviewRefusal(reviewed)).toContain(
			"this same write adds or edits",
		);
		expect(selfReviewRefusal(reviewed, "Build it.\n")).not.toBeNull();
	});

	it("refuses an edited override whose reviewed line is rekeyed with it", () => {
		const before = `**Gate judge override:** an older reason\n${REVIEWED_LINE}\n`;
		expect(selfReviewRefusal(reviewed, before)).not.toBeNull();
	});

	it("passes a reviewed line added beneath an override already there", () => {
		expect(selfReviewRefusal(reviewed, `${OVERRIDE_LINE}\n`)).toBeNull();
		expect(
			selfReviewRefusal(
				reviewed,
				`${OVERRIDE_LINE.replace("build up", "build  up")}\n`,
			),
		).toBeNull();
	});

	it("passes an override alone, or one whose reviewed line does not match it", () => {
		expect(selfReviewRefusal(`${OVERRIDE_LINE}\n`)).toBeNull();
		expect(
			selfReviewRefusal(`${OVERRIDE_LINE}, and more\n${REVIEWED_LINE}\n`),
		).toBeNull();
		expect(selfReviewRefusal(`${REVIEWED_LINE}\n`)).toBeNull();
	});
});

describe("a waived acceptance check's runs-by date (#8022)", () => {
	const Waived =
		"**Waived check:** calibration against the founder's verdicts — from #268";
	const Basis =
		"**Gate basis:** first occurrence of one event; the runs-by date is the one-week bound (#5687 Q1)";
	const gated = (segment: string) =>
		`**Gated on:** the round log holds a row — check: \`echo "0 of 1 rows"\`${segment} — abandon if: the critic is replaced`;
	const kinds = (body: string) =>
		wordedBasisFaults(body)
			.map((f) => f.kind)
			.filter((k) => k.startsWith("waiver"));

	it("reads the date wherever it sits before the abandon clause, keeping the command whole", () => {
		expect(gateOnOf(gated(" — runs by: 2026-12-29"))).toEqual({
			condition: "the round log holds a row",
			command: '`echo "0 of 1 rows"`',
			abandonIf: "the critic is replaced",
			runsBy: "2026-12-29",
		});
		expect(
			gateOnOf(
				"**Gated on:** x — runs by: 2026-12-29 — check: `y` — abandon if: z",
			),
		).toMatchObject({ condition: "x", command: "`y`", runsBy: "2026-12-29" });
	});

	it("is malformed on a date that is no day, or on two dates", () => {
		expect(gateOnOf(gated(" — runs by: 2026-02-30"))).toMatchObject({
			malformed: true,
			reason: "a `runs by:` that is not a YYYY-MM-DD date",
		});
		expect(
			gateOnOf(gated(" — runs by: 2026-12-20 — runs by: 2026-12-21")),
		).toMatchObject({ malformed: true, reason: "more than one `— runs by:`" });
	});

	it("stops holding from the date's WITA day, and holds the day before", () => {
		const body = gated(" — runs by: 2026-08-25");
		expect(resolveGate(body, WITA_24_UTC_23).gateOnHolds).toBe(true);
		expect(resolveGate(body, WITA_25_UTC_24).gateOnHolds).toBe(false);
		expect(isRunsByDue(gateOnOf(body), WITA_25_UTC_24)).toBe(true);
		expect(resolveGate(gated(""), WITA_25_UTC_24).gateOnHolds).toBe(true);
	});

	it("refuses a gate holding a waived check with no date, and asks nothing of a gate with no waiver", () => {
		const undated = `${Waived}\n\n${gated("")}\n${Basis}`;
		expect(kinds(undated)).toEqual(["waiver-undated"]);
		expect(kinds(`${gated("")}\n${Basis}`)).toEqual([]);
		expect(basisRefusal(basisFaults(undated))).toContain(
			"carries no `— runs by: YYYY-MM-DD` date",
		);
	});

	it("refuses a date more than a week out, unless the basis cites the founder round that set the longer wait (#8040)", () => {
		vi.stubEnv("WFC_NOW", "2026-12-15T02:00:00Z");
		const late = `${Waived}\n\n${gated(" — runs by: 2026-12-23")}\n${Basis}`;
		const [f] = wordedBasisFaults(late).filter((x) => x.kind === "waiver-late");
		expect(f).toMatchObject({
			late: { date: "2026-12-23", latest: "2026-12-22" },
		});
		expect(
			kinds(
				late.replace("(#5687 Q1)", "(#5687 Q1); longer wait set by #7938 Q2"),
			),
		).toEqual([]);
		expect(
			kinds(late.replace("(#5687 Q1)", "(#5687 Q1); one row is #7938 Q2's")),
		).toEqual(["waiver-late"]);
		expect(
			kinds(`${Waived}\n\n${gated(" — runs by: 2026-12-22")}\n${Basis}`),
		).toEqual([]);
	});

	it("holds a waived check behind a calendar date to the same week", () => {
		vi.stubEnv("WFC_NOW", "2026-12-15T02:00:00Z");
		const until = (iso: string) =>
			`${Waived}\n\n**Gated until:** ${iso} — the round runs\n${Basis}`;
		expect(kinds(until("2027-03-01"))).toEqual(["waiver-late"]);
		expect(kinds(until("2026-12-20"))).toEqual([]);
	});

	const dated = (basis: string) =>
		`${Waived}\n\n${gated(" — runs by: 2026-12-20")}\n**Gate basis:** ${basis}`;
	const untilDated = (basis: string) =>
		`${Waived}\n\n**Gated until:** 2026-12-20 — the round runs\n**Gate basis:** ${basis}`;
	const warranted =
		"runs by 2026-12-20, the first Sunday the weekly round log (`scripts/round-log.js`) writes, at 1 row a week";

	it("refuses a runs-by date its basis does not name or warrant (#8039)", () => {
		vi.stubEnv("WFC_NOW", "2026-12-15T02:00:00Z");
		expect(basisFaults(dated(warranted))).toEqual([]);
		expect(basisFaults(dated("the round log fills up"))).toEqual([
			{ kind: "unnamed-window", text: "2026-12-20" },
			{ kind: "no-warrant", text: "the round log fills up", cited: [] },
		]);
		expect(
			basisFaults(dated("runs by 2026-12-20, when the round log fills up")),
		).toEqual([
			{
				kind: "no-warrant",
				text: "runs by 2026-12-20, when the round log fills up",
				cited: [],
			},
		]);
		expect(
			basisFaults(dated("`2026-12-20`, the weekly log at 1 row a week")),
		).toMatchObject([{ kind: "unnamed-window", text: "2026-12-20" }]);
		expect(
			basisRefusal(basisFaults(dated("the round log fills up"))),
		).toContain('"2026-12-20"');
	});

	it("refuses a waived check's Gated-until date its basis does not name, and asks nothing of another gate's date (#8039)", () => {
		vi.stubEnv("WFC_NOW", "2026-12-15T02:00:00Z");
		expect(basisFaults(untilDated(warranted))).toEqual([]);
		expect(basisFaults(untilDated("the round log fills up"))).toMatchObject([
			{ kind: "unnamed-window", text: "2026-12-20" },
			{ kind: "no-warrant" },
		]);
		const second = `${dated(warranted)}\n\n**Gated until:** 2026-12-18 — vendor reopens\n**Gate basis:** vendor reopens (#4000)`;
		expect(
			basisFaults(second).filter((f) => f.kind === "unnamed-window"),
		).toEqual([]);
	});

	it("holds a pattern day fault only where the old body wrote that day as a window (#8039)", () => {
		vi.stubEnv("WFC_NOW", "2026-12-15T02:00:00Z");
		const unnamed = warranted.replace("2026-12-20", "Sunday");
		const waiverAdded = untilDated(unnamed);
		expect(
			faultsAdded(wordedBasisFaults(waiverAdded), {
				body: waiverAdded,
				before: waiverAdded.replace(`${Waived}\n\n`, ""),
			}),
		).toMatchObject([{ kind: "unnamed-window", text: "2026-12-20" }]);
		const before = dated("the round log fills up");
		const edited = `${before}\n\nMore prose.`;
		expect(
			faultsAdded(wordedBasisFaults(edited), { body: edited, before }),
		).toEqual([]);
	});

	it("leaves a model-raised day fault to the quoted-before rule (#8039)", () => {
		const vendor =
			"**Gated until:** 2026-12-20 — vendor reopens\n**Gate basis:** vendor reopens (#4000)";
		const modelFault = {
			kind: "unnamed-window" as const,
			text: "2026-12-20",
			words: "**Gated until:** 2026-12-20 — vendor reopens",
			window: "2026-12-20",
			by: "model" as const,
		};
		expect(
			faultsAdded([modelFault], {
				body: `${vendor}\n\nMore prose.`,
				before: vendor,
			}),
		).toEqual([]);
	});

	it("holds a fault the body already carried before the edit", () => {
		const undated = `${Waived}\n\n${gated("")}\n${Basis}`;
		const edited = `${undated}\n\nMore prose.`;
		expect(
			faultsAdded(wordedBasisFaults(edited), {
				body: edited,
				before: undated,
			}).filter((f) => f.kind === "waiver-undated"),
		).toEqual([]);
	});
});
