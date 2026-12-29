import { describe, expect, it } from "vitest";
import { type ClosedIssue, windowOf } from "./closed-issues.mts";
import type { Stratum } from "./cut-sample.mts";
import {
	buildMorningLine,
	buildPoolRow,
	buildRow,
	type Cut,
	drawWeek,
	filterCandidates,
	LONG_RUN_DAYS,
	mergeVerdicts,
	POOL_UNDER,
	parseCuts,
	parseRows,
	type Row,
	readingSpan,
	splitCuts,
	type Verdict,
	WINDOW_DAYS,
} from "./lapse-check.mts";

const NOW = Date.parse("2026-12-15T09:00:00Z");
const DAY = 86_400_000;
const buildIssue = (
	number: number,
	title: string,
	body = "",
	comments: string[] = [],
): ClosedIssue => ({
	number,
	title,
	body,
	closedAt: "2026-12-10T00:00:00Z",
	labels: [],
	comments,
});
const buildCut = (over: Partial<Cut> = {}): Cut => ({
	id: "notify",
	ticket: 8053,
	cutAt: "2026-11-01T00:00:00Z",
	shadowLog: "log.jsonl",
	predictedPer100: 0.1,
	restoredAt: null,
	...over,
});
const buildVerdict = (
	isEscape: boolean,
	over: Partial<Verdict> = {},
): Verdict => ({
	escape: isEscape,
	founderReaching: false,
	outsideVisible: false,
	...over,
});
type Candidate = ReturnType<typeof filterCandidates>[number];
const buildCand = (number: number, causedBy: string[] = []): Candidate => ({
	number,
	title: `t${number}`,
	closedAt: "2026-12-10T00:00:00Z",
	signals: ["caused-by"],
	causedBy,
});
const closedOn = (
	n: number,
	at = "2026-12-10T00:00:00Z",
	first = 1000,
): ClosedIssue[] =>
	Array.from({ length: n }, (_, i) => ({
		...buildIssue(first + i, "t"),
		closedAt: at,
	}));
const WINDOW = windowOf(NOW, WINDOW_DAYS);
const SHADOW = new Map([["notify", ["abc1234ffff"]]]);

describe("the window a reading covers", () => {
	it("is the 28 whole UTC days before now", () => {
		expect(WINDOW.start).toBe("2026-11-17T00:00:00.000Z");
		expect(WINDOW.end).toBe("2026-12-15T00:00:00.000Z");
		expect(WINDOW.days).toHaveLength(28);
		expect(WINDOW.days[0]).toBe("2026-11-17");
		expect(WINDOW.days.at(-1)).toBe("2026-12-14");
	});
});

describe("which closed tickets the escape filter lists (#7947)", () => {
	it("keeps a cause line, red main and fault wording, and drops the four exclusions", () => {
		const got = filterCandidates([
			buildIssue(1, "Fix X", "**Caused by:** abc1234"),
			buildIssue(2, "Red main: test y fails"),
			buildIssue(3, "Hook z broke since 0123abcd"),
			buildIssue(4, "Ordinary work"),
			buildIssue(5, "Re-measure the census rows", "**Caused by:** abc1234"),
			buildIssue(6, "Unwind abc1234: it did not stop q", "regression"),
			buildIssue(7, "Fix queue/x, dropped by the queue lander", "red on main"),
			buildIssue(8, "Fix the #12 review findings", "regression"),
			buildIssue(9, "The scheduled sweep failed on main today"),
		]);
		expect(got.map((c) => [c.number, c.signals])).toEqual([
			[1, ["caused-by"]],
			[2, ["red-main"]],
			[3, ["wording"]],
			[9, ["red-main"]],
		]);
		expect(got[0]?.causedBy).toEqual(["abc1234"]);
	});

	it("keeps a census ticket that is a fault, not a re-measure", () => {
		expect(
			filterCandidates([
				buildIssue(1, "Census check crashes on an empty repo since 1234abcd"),
				buildIssue(2, "Census check writes no rows", "**Caused by:** abc1234"),
				buildIssue(3, "Re-anchor the census rows", "**Caused by:** abc1234"),
			]).map((c) => c.number),
		).toEqual([1, 2]);
	});

	it("reads a cause line from a comment", () => {
		const [got] = filterCandidates([
			buildIssue(9, "Fix Y", "", ["triage\n**Caused by:** deadbeef"]),
		]);
		expect(got?.causedBy).toEqual(["deadbeef"]);
	});
});

describe("a week's verdicts over last week's", () => {
	it("carries last week's, lets this week's win, and names gaps and strays", () => {
		const got = mergeVerdicts(
			[buildCand(1), buildCand(2), buildCand(4)],
			{
				"1": buildVerdict(false),
				"2": buildVerdict(false),
				"9": buildVerdict(true),
			},
			{ "2": buildVerdict(true), "3": buildVerdict(true) },
		);
		expect(got.verdicts).toEqual({
			"1": buildVerdict(false),
			"2": buildVerdict(true),
		});
		expect(got.faults).toEqual([
			"#4 is not classified",
			"#3 is classified but is no candidate",
		]);
	});
});

type RowInput = Parameters<typeof buildRow>[0];
const CORE: Pick<
	RowInput,
	"repo" | "isPooled" | "budget" | "strata" | "pastStrata"
> = {
	repo: "workflow-core",
	isPooled: false,
	budget: 3,
	strata: [],
	pastStrata: [],
};
const buildStratum = (
	logged: number,
	{ read, faults }: { read: number; faults: number },
	over: Partial<Stratum> = {},
): Stratum => ({
	cut: "notify",
	start: WINDOW.start,
	end: WINDOW.end,
	logged,
	reads: Object.fromEntries(
		Array.from({ length: read }, (_, i) => [
			`sha${i}`,
			{
				fault: i < faults,
				outsideVisible: false,
				why: "w",
				at: WINDOW.start,
			},
		]),
	),
	...over,
});
const buildCoreRow = (
	input: Omit<RowInput, keyof typeof CORE> & Partial<RowInput>,
) => buildRow({ ...CORE, ...input });

describe("the weekly row and its put-back readings", () => {
	it("counts escapes per 100 and traces one to its cut by sha prefix", () => {
		const row = buildCoreRow({
			nowMs: NOW,
			issues: closedOn(200),
			candidates: [buildCand(1, ["abc1234"]), buildCand(2), buildCand(3)],
			verdicts: {
				"1": buildVerdict(true, { founderReaching: true }),
				"2": buildVerdict(true),
				"3": buildVerdict(false),
			},
			cuts: [buildCut({ predictedPer100: 1 })],
			shadow: SHADOW,
			untraced: new Map(),
		});
		expect(row.per100).toBe(1);
		expect(row.founderReaching).toBe(1);
		expect(row.escapeList.map((e) => e.cuts)).toEqual([["notify"], []]);
		expect(row.readings).toEqual([]);
	});

	const buildOverRow = (faults: number, over: Partial<RowInput> = {}) =>
		buildCoreRow({
			nowMs: NOW,
			issues: closedOn(1000),
			candidates: [],
			verdicts: {},
			cuts: [
				buildCut({ predictedPer100: 5 }),
				buildCut({
					id: "new",
					cutAt: "2026-12-05T00:00:00Z",
					predictedPer100: 5,
				}),
			],
			shadow: new Map(),
			untraced: new Map(),
			strata: [buildStratum(100, { read: 20, faults })],
			...over,
		});

	it("asks for a pin move where the cut is already put back in a later release", () => {
		const cuts = [buildCut({ restoredAt: "2026-12-12T00:00:00Z" })];
		expect(buildOverRow(7, { cuts }).readings[0]?.act).toContain(
			"move the workflow-core pin past 2026-12-12T00:00:00Z",
		);
	});

	it("puts the most recent active cut back where a cut lets through over 3 per 100, and none under it (R8636-1)", () => {
		expect(buildOverRow(7).cutFaults?.per100).toBe(3.5);
		expect(buildOverRow(7).readings).toEqual([
			expect.objectContaining({ kind: "over-budget", cut: "new" }),
		]);
		expect(buildOverRow(6).cutFaults?.per100).toBe(3);
		expect(buildOverRow(6).readings).toEqual([]);
	});

	it("puts no limit on what the keyword filter counts", () => {
		const candidates = Array.from({ length: 50 }, (_, i) => buildCand(i + 1));
		const row = buildOverRow(0, {
			candidates,
			verdicts: Object.fromEntries(
				candidates.map((c) => [String(c.number), buildVerdict(true)]),
			),
			issues: closedOn(100),
		});
		expect(row.per100).toBe(50);
		expect(row.readings).toEqual([]);
	});

	it("adds the draws of earlier weeks still in the window", () => {
		const week = {
			start: "2026-12-01T00:00:00.000Z",
			end: "2026-12-08T00:00:00.000Z",
		};
		const row = buildOverRow(0, {
			pastStrata: [buildStratum(100, { read: 20, faults: 7 }, week)],
		});
		expect(row.cutFaults).toMatchObject({
			per100: 3.5,
			byCut: [{ cut: "notify", logged: 200, read: 40, faults: 7 }],
		});
	});

	it("puts a cut back at once for an outside-visible escape traced to it, whatever its rate", () => {
		const row = buildCoreRow({
			nowMs: NOW,
			issues: closedOn(100),
			candidates: [buildCand(1, ["abc1234"])],
			verdicts: { "1": buildVerdict(true, { outsideVisible: true }) },
			cuts: [buildCut({ predictedPer100: 0.4 })],
			shadow: SHADOW,
			untraced: new Map(),
		});
		expect(row.readings.map((r) => [r.kind, r.cut])).toEqual([
			["severe", "notify"],
		]);
	});

	it("puts a cut back at once for an outside-visible fault read in its sample, in any repo", () => {
		const row = buildOverRow(0, {
			repo: "a",
			isPooled: true,
			strata: [
				buildStratum(
					1,
					{ read: 0, faults: 0 },
					{
						reads: {
							abc: {
								fault: true,
								outsideVisible: true,
								why: "w",
								at: WINDOW.start,
							},
						},
					},
				),
			],
		});
		expect(row.readings).toEqual([
			expect.objectContaining({ kind: "severe", cut: "notify" }),
		]);
	});

	it("reads a cut whose shadow log is untraced as untraced, never as clean (#8144)", () => {
		const row = buildCoreRow({
			nowMs: NOW,
			issues: closedOn(100),
			candidates: [buildCand(1, ["abc1234"])],
			verdicts: { "1": buildVerdict(true, { outsideVisible: true }) },
			cuts: [buildCut({ predictedPer100: 0.4 })],
			shadow: new Map(),
			untraced: new Map([["notify", "state directory /x is not here"]]),
		});
		expect(row.readings).toEqual([
			{
				kind: "untraced",
				cut: "notify",
				act: "trace notify (#8053) where its shadow log reads: state directory /x is not here",
			},
		]);
	});

	it("rates a cut made inside the window over the tickets closed since it", () => {
		const row = buildCoreRow({
			nowMs: NOW,
			issues: [
				...closedOn(2300, "2026-12-01T00:00:00Z"),
				...closedOn(300, "2026-12-13T00:00:00Z", 5000),
			],
			candidates: [],
			verdicts: {},
			cuts: [buildCut({ cutAt: "2026-12-12T00:00:00Z" })],
			strata: [buildStratum(10, { read: 10, faults: 1 })],
			shadow: SHADOW,
			untraced: new Map(),
		});
		expect(row.cutFaults?.per100).toBe(0.04);
		expect(row.readings.map((r) => r.kind)).toEqual(["rescore"]);
	});
});

describe("a row read back from the dataset", () => {
	it("refuses a row of the wrong shape, naming the field", () => {
		expect(() => parseRows([{ date: 1 }], "rows")).toThrow(
			"field date is not a string",
		);
	});

	it("refuses a reading of no known kind", () => {
		const row = buildCoreRow({
			nowMs: NOW,
			issues: [],
			candidates: [],
			verdicts: {},
			cuts: [],
			shadow: new Map(),
			untraced: new Map(),
		});
		expect(() =>
			parseRows([{ ...row, readings: [{ kind: "later", act: "" }] }], "rows"),
		).toThrow("reading kind is not one of");
	});
});

describe("the cuts registry", () => {
	it("refuses a cut whose cutAt is no date, which would mute its re-score", () => {
		expect(() => parseCuts([{ ...buildCut(), cutAt: "soon" }])).toThrow(
			"notify: cutAt is not a date",
		);
	});

	it("refuses a restoredAt that is not a date", () => {
		expect(() => parseCuts([buildCut({ restoredAt: "soon" })])).toThrow(
			"restoredAt is not a date",
		);
	});
});

describe("the morning review's let-through faults line", () => {
	const row = buildCoreRow({
		nowMs: NOW,
		issues: closedOn(300),
		candidates: [buildCand(1)],
		verdicts: { "1": buildVerdict(true, { founderReaching: true }) },
		cuts: [],
		shadow: new Map(),
		untraced: new Map(),
		strata: [buildStratum(30, { read: 10, faults: 1 })],
	});

	it("gives the cuts' estimate against the allowance, the founder-reaching count, and a stale row's age", () => {
		expect(parseRows([JSON.parse(JSON.stringify(row))], "row")).toEqual([row]);
		expect(buildMorningLine([row], NOW + 9 * DAY)).toBe(
			"The cuts let through an estimated 1 faults per 100 closed tickets (95% interval 0.03 to 5.57) over the 28 days to 2026-12-15, against the 3 allowed; 1 known escapes reached you. The weekly row is 9 days old.",
		);
	});

	it("leaves the readings to retro-sweep's delegated decisions (R7738-615)", () => {
		const line = buildMorningLine(
			[{ ...row, readings: [{ kind: "severe", cut: "notify", act: "x" }] }],
			NOW,
		);
		expect(line).toMatch(/1 known escapes reached you\.$/);
	});

	it("names each other repo whose newest row is over its limit", () => {
		const buildOver = (repo: string, isOver: boolean): Row => ({
			...row,
			repo,
			readings: isOver
				? [{ kind: "over-budget", cut: "notify", act: `${repo}: put back` }]
				: [],
		});
		expect(
			buildMorningLine(
				[
					buildOver("a", true),
					buildOver("b", true),
					row,
					buildOver("a", false),
				],
				NOW,
			),
		).toMatch(/1 known escapes reached you\. Over its limit — b: put back\.$/);
	});
});

describe("a repo judged alone, or in the pool (#8637)", () => {
	const buildRepoRow = (
		stratum: Stratum,
		closed: number,
		over: Partial<RowInput> = {},
	) =>
		buildCoreRow({
			nowMs: NOW,
			issues: closedOn(closed),
			candidates: [],
			verdicts: {},
			cuts: [buildCut({ predictedPer100: 0.01 })],
			shadow: SHADOW,
			untraced: new Map([["notify", "not here"]]),
			strata: [stratum],
			...over,
		});

	it("reads only the limit elsewhere, naming the newest cut in force there", () => {
		const row = buildRepoRow(buildStratum(10, { read: 10, faults: 5 }), 100, {
			repo: "a",
		});
		expect(row.readings).toEqual([
			{
				kind: "over-budget",
				cut: "notify",
				act: "a: the cuts let through 5 faults per 100 closed tickets (95% interval 1.62 to 11.67), over the 3 allowed: put back notify (#8053) (R8636-1)",
			},
		]);
	});

	it("holds the pool to the same 3 over its members' draws, and gives them no limit of their own", () => {
		const buildMember = (repo: string, faults: number, closed: number) =>
			buildRepoRow(buildStratum(10, { read: 10, faults }), closed, {
				repo,
				isPooled: true,
				issues: [
					...closedOn(closed),
					...closedOn(closed * 2, "2026-10-01T00:00:00Z", 5000),
				],
				candidates: [{ ...buildCand(5000), closedAt: "2026-10-01T00:00:00Z" }],
				verdicts: { "5000": buildVerdict(true) },
			});
		const now = [buildMember("a", 3, 60), buildMember("b", 1, 40)];
		expect(now.flatMap((r) => r.readings)).toEqual([]);
		const pool = buildPoolRow(
			now.map((row) => ({ row, strata: row.strata, inForce: [] })),
			3,
		);
		expect(pool).toMatchObject({
			repo: "pool",
			closed: 100,
			cutFaults: { per100: 4 },
			longRun: { closed: 300, escapes: 2 },
		});
		expect(pool?.readings).toEqual([
			expect.objectContaining({ kind: "over-budget", cut: null }),
		]);
	});
});

describe("which span a repo is read over (#8637)", () => {
	const longSpan = windowOf(NOW, LONG_RUN_DAYS);

	it("pools a repo that closed under the floor, over the long span", () => {
		expect(readingSpan("a", POOL_UNDER - 1, NOW)).toEqual({
			isPooled: true,
			span: longSpan,
		});
		expect(readingSpan("a", POOL_UNDER, NOW)).toEqual({
			isPooled: false,
			span: WINDOW,
		});
	});

	it("never pools workflow-core", () => {
		expect(readingSpan("workflow-core", 0, NOW).isPooled).toBe(false);
	});

	it("counts a pooled repo's row over the window, and its long run over the span", () => {
		const old = "2026-10-01T00:00:00Z";
		const row = buildCoreRow({
			repo: "a",
			isPooled: true,
			nowMs: NOW,
			issues: [
				...closedOn(2),
				...closedOn(3, old, 5000),
				{ ...buildIssue(9000, "t"), closedAt: old, labels: ["bug"] },
			],
			candidates: [buildCand(1000), { ...buildCand(5000), closedAt: old }],
			verdicts: {
				"1000": buildVerdict(true),
				"5000": buildVerdict(true),
			},
			cuts: [],
			shadow: new Map(),
			untraced: new Map(),
		});
		expect(row).toMatchObject({
			standing: "pooled",
			window: { start: WINDOW.start, end: WINDOW.end },
			closed: 2,
			candidates: 1,
			escapes: 1,
			bugs: 0,
			longRun: { closed: 6, escapes: 2 },
		});
	});
});

describe("where a weekly draw starts and what it is weighed over (#8647)", () => {
	const buildLogged = (sha: string, day: string) => ({
		sha,
		atMs: Date.parse(`${day}T12:00:00Z`),
		skipped: {},
	});
	const buildLogs = (repo: string, isPooled: boolean, closed: number) => ({
		repo,
		putBack: new Set<string>(),
		isPooled,
		closedInWindow: closed,
		logged: new Map([
			[
				"notify",
				[buildLogged("aa", "2026-12-02"), buildLogged("bb", "2026-12-12")],
			],
		]),
	});
	const [startDay, endDay] = [WINDOW.start, WINDOW.end];

	it("starts at the cut's last recorded draw, else at the window, and stops at its end", () => {
		const past = buildCoreRow({
			...CORE,
			nowMs: NOW,
			issues: closedOn(10),
			candidates: [],
			verdicts: {},
			cuts: [],
			shadow: new Map(),
			untraced: new Map(),
			strata: [
				buildStratum(
					1,
					{ read: 1, faults: 0 },
					{ end: "2026-12-08T00:00:00.000Z" },
				),
			],
		});
		const draws = drawWeek(
			[buildLogs("workflow-core", false, 10), buildLogs("a", false, 10)],
			[past],
			WINDOW,
		);
		expect(draws.get("workflow-core")).toMatchObject([
			{
				start: "2026-12-08T00:00:00.000Z",
				end: endDay,
				drawn: [{ sha: "bb" }],
			},
		]);
		expect(draws.get("a")?.[0]).toMatchObject({ start: startDay });
		expect(draws.get("a")?.[0]?.drawn).toHaveLength(2);
	});

	it("weighs a pooled repo over the pool's closes", () => {
		const draws = drawWeek(
			[
				buildLogs("a", true, 10),
				buildLogs("b", true, 30),
				buildLogs("c", false, 200),
			],
			[],
			WINDOW,
		);
		expect([...draws.values()].map(([d]) => d?.judgedOver)).toEqual([
			40, 40, 200,
		]);
	});

	it("draws nothing for a cut put back there", () => {
		const logs = { ...buildLogs("a", false, 10), putBack: new Set(["notify"]) };
		expect(drawWeek([logs], [], WINDOW).get("a")).toEqual([]);
	});
});

describe("the cuts in force at a pinned release (#8647)", () => {
	it("puts a cut back only from a release later than its restoration", () => {
		const cuts = parseCuts([
			{
				id: "a",
				ticket: 1,
				cutAt: "2026-12-02T00:00:00Z",
				restoredAt: "2026-12-10T00:00:00Z",
				shadowLog: "a.jsonl",
				predictedPer100: 0.1,
			},
		]);
		const splitAt = (pin: string) => {
			const { inForce, putBack } = splitCuts(cuts, Date.parse(pin));
			return [inForce.map((c) => c.id), [...putBack]];
		};
		expect(splitAt("2026-12-01T00:00:00Z")).toEqual([[], []]);
		expect(splitAt("2026-12-05T00:00:00Z")).toEqual([["a"], []]);
		expect(splitAt("2026-12-11T00:00:00Z")).toEqual([[], ["a"]]);
	});
});
