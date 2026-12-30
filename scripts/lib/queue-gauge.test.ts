// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
	buildCrossingLines,
	buildQueueLine,
	buildWaitedText,
	queueCrossings,
	queueGaugeOf,
} from "./queue-gauge.js";
import { queueBaseline } from "./queue-log.js";

const MIN = 60_000;
const NOW = Date.parse("2026-11-06T12:00:00Z");
const A = "a".repeat(40);

type Event = "enqueue" | "take" | "land" | "drop" | "settle" | "close";
const buildRow = (min: number, event: Event, name: string) => ({
	at: NOW - min * MIN,
	event,
	ref: `refs/heads/queue/${name}`,
	sha: A,
});

const week = (n: number, wait: number) =>
	Array.from({ length: n }, (_, i) => [
		buildRow(5000 - i, "enqueue", `r${i}`),
		buildRow(5000 - i - wait, "land", `r${i}`),
	])
		.flat()
		.sort((a, b) => a.at - b.at);

const waiting = (...ages: number[]) =>
	ages.map((age, i) => ({ name: `w${i}`, sha: A, since: NOW - age * MIN }));

const EMPTY = queueBaseline([], NOW);
const UP = { floor: 0, wakes: [] };
const FLOORS = { ageMs: 60 * MIN, depth: 10 };

const queueLimits = (b: ReturnType<typeof queueBaseline>) =>
	queueCrossings({ now: NOW, waiting: [], baseline: b }, UP).limits;

describe("the limits", () => {
	it("holds the floors on an empty baseline", () => {
		expect(queueLimits(EMPTY)).toEqual(FLOORS);
	});

	it("holds the floors on a tiny baseline", () => {
		const b = queueBaseline(week(3, 5), NOW);
		expect(b.p90Ms).toBe(5 * MIN);
		expect(queueLimits(b)).toEqual(FLOORS);
	});

	it("is twice the p90s where they pass the floors", () => {
		const b = queueBaseline(week(12, 90), NOW);
		expect(b.p90Ms).toBe(90 * MIN);
		expect(b.depthP90).toBe(11);
		expect(queueLimits(b)).toEqual({ ageMs: 180 * MIN, depth: 22 });
	});
});

describe("queueCrossings", () => {
	it("crosses the floor of an empty baseline past 60 min and past 10 refs", () => {
		const c = queueCrossings(
			{
				now: NOW,
				waiting: waiting(61, ...new Array(10).fill(1)),
				baseline: EMPTY,
			},
			UP,
		);
		expect(c.age).toEqual(
			expect.objectContaining({ name: "w0", waitedMs: 61 * MIN }),
		);
		expect(c.depth).toBe(11);
	});

	it("crosses neither at the limits themselves", () => {
		const c = queueCrossings(
			{
				now: NOW,
				waiting: waiting(60, ...new Array(9).fill(1)),
				baseline: EMPTY,
			},
			UP,
		);
		expect(c.age).toBeNull();
		expect(c.depth).toBeNull();
	});

	it("crosses neither with none waiting", () => {
		const c = queueCrossings({ now: NOW, waiting: [], baseline: EMPTY }, UP);
		expect([c.age, c.depth]).toEqual([null, null]);
	});

	it("holds a busy week's queue to its own baseline", () => {
		const b = queueBaseline(week(12, 90), NOW);
		const g = {
			now: NOW,
			waiting: waiting(150, ...new Array(15).fill(1)),
			baseline: b,
		};
		expect(queueCrossings(g, UP)).toEqual(
			expect.objectContaining({ age: null, depth: null }),
		);
		const lines = buildCrossingLines(
			queueCrossings(
				{ ...g, waiting: waiting(181, ...new Array(24).fill(1)) },
				UP,
			),
			b,
		);
		expect(lines.age).toBe(
			`queue/w0 has waited 3 h 1 min, since ${new Date(NOW - 181 * MIN).toISOString()}, past its limit of 3 h 0 min, the larger of 2 × the 7-day p90 time in queue (1 h 30 min) and 60 min`,
		);
		expect(lines.depth).toBe(
			"25 queue refs wait, past the limit of 22, the larger of 2 × the 7-day p90 depth (11) and 10",
		);
	});
});

describe("queueGaugeOf", () => {
	const x = { name: "x", sha: A, pushedAt: NOW - 62 * MIN };
	const landed = [
		buildRow(62, "enqueue", "x"),
		buildRow(50, "take", "x"),
		buildRow(3, "land", "x"),
	];
	const waitingOf = (rows: typeof landed, queue = [x]) =>
		queueGaugeOf(queue, rows, NOW).waiting;

	it("leaves out a ref whose current sha landed but is still on origin (#8630)", () => {
		const y = { name: "y", sha: A, pushedAt: NOW - 5 * MIN };
		expect(waitingOf(landed, [x, y])).toEqual([
			{ name: "y", sha: A, since: NOW - 5 * MIN },
		]);
	});

	it.each(["settle", "close"] as const)(
		"leaves out a landed ref whose `%s` row follows its land (#8660)",
		(event) => {
			expect(waitingOf([...landed, buildRow(2, event, "x")])).toEqual([]);
		},
	);

	it("counts a landed sha pushed again from its new enqueue", () => {
		expect(waitingOf([...landed, buildRow(1, "enqueue", "x")])).toEqual([
			{ name: "x", sha: A, since: NOW - MIN },
		]);
	});

	it("counts new work on a landed ref from its push where no row names its sha", () => {
		const sha = "b".repeat(40);
		const pushedAt = NOW - 2 * MIN;
		expect(waitingOf(landed, [{ name: "x", sha, pushedAt }])).toEqual([
			{ name: "x", sha, since: pushedAt },
		]);
	});

	it("counts a ref with no logged row from its push", () => {
		expect(waitingOf([])).toEqual([
			{ name: "x", sha: A, since: NOW - 62 * MIN },
		]);
	});
});

describe("the age crossing on a machine that was off", () => {
	it("counts only the time since boot, naming the time the machine was off (#7481)", () => {
		const g = { now: NOW, waiting: waiting(7 * 60), baseline: EMPTY };
		const booted = { floor: NOW - 30 * MIN, wakes: [] };
		expect(queueCrossings(g, booted)).toEqual(
			expect.objectContaining({
				oldest: expect.objectContaining({
					waitedMs: 30 * MIN,
					frozenMs: 0,
					beforeClockMs: 390 * MIN,
				}),
				age: null,
			}),
		);
		const late = queueCrossings(g, { floor: NOW - 61 * MIN, wakes: [] });
		expect(buildCrossingLines(late, EMPTY).age).toBe(
			`queue/w0 has waited 1 h 1 min of up time, not counting 5 h 59 min before the machine clock last restarted, at boot or on a lost marker, since ${new Date(NOW - 420 * MIN).toISOString()}, past its limit of 1 h 0 min, the larger of 2 × the 7-day p90 time in queue (none) and 60 min`,
		);
	});

	it("leaves out a frozen stretch the clock recorded", () => {
		const g = { now: NOW, waiting: waiting(90), baseline: EMPTY };
		const froze = {
			floor: 0,
			wakes: [{ from: NOW - 60 * MIN, to: NOW - 10 * MIN, frozen: 40 * MIN }],
		};
		const w = { waitedMs: 50 * MIN, frozenMs: 40 * MIN, beforeClockMs: 0 };
		expect(queueCrossings(g, froze).oldest).toEqual(expect.objectContaining(w));
		expect(buildWaitedText(w)).toBe(
			"0 h 50 min of up time, not counting 0 h 40 min the machine was frozen",
		);
	});
});

describe("buildQueueLine", () => {
	it("prints the waiting refs, the oldest's wait and the 7-day figures off a canned log", () => {
		const b = queueBaseline(
			[
				buildRow(100, "enqueue", "a"),
				buildRow(90, "enqueue", "b"),
				buildRow(80, "take", "a"),
				buildRow(70, "land", "a"),
				buildRow(60, "land", "b"),
			],
			NOW,
		);
		expect(
			buildQueueLine({ now: NOW, waiting: waiting(42, 7), baseline: b }),
		).toBe(
			"queue: 2 waiting, the oldest queue/w0 for 0 h 42 min; time in queue over 7 days p50 0 h 30 min, p90 0 h 30 min across 2 landed or dropped; depth p90 2.",
		);
	});

	it("says so where nothing waits and nothing landed", () => {
		expect(buildQueueLine({ now: NOW, waiting: [], baseline: EMPTY })).toBe(
			"queue: none waiting; nothing landed or dropped in 7 days; depth p90 none.",
		);
	});
});
