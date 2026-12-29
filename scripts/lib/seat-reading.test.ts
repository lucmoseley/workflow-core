// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readAllowance, STALE_MS } from "./allowance.js";
import { DEFAULT_CEILINGS } from "./dispatch-sessions.js";
import { decideTick, FULL, hasRoom } from "./refill-decide.js";
import { buildRow, buildSeat, MIN, NOW } from "./refill-loop-fixture.ts";
import { seatIdOf } from "./refill-seats.js";
import { writeCredentials } from "./seat-credentials-testkit.ts";
import {
	buildLoggedOutLines,
	capSizer,
	ceilingsOf,
	loggedOutAfter,
	overflowReadings,
	probeOutcome,
	readSeat,
	readSizedSeats,
	seatsDueRead,
	seatTriedAfter,
	sizeParkerSeats,
	sizeResumeSeats,
} from "./seat-reading.js";

const AT_WEEK_CEILING = ceilingsOf({}).week;

import { buildUsageCache } from "./usage-probe-fake.ts";

const NO_TRIES = { triedAt: {}, now: NOW };

const withSeatDir = <T>(use: (seat: string) => T): T => {
	const seat = fs.mkdtempSync(path.join(os.tmpdir(), "seat-login-"));
	try {
		return use(seat);
	} finally {
		fs.rmSync(seat, { recursive: true, force: true });
	}
};

const planSeat = (name: string, weekFull: boolean) =>
	buildSeat(name, weekFull ? FULL : 50, 10);

const buildOverflowSeat = (dir: string) => ({
	dir,
	kind: "overflow" as const,
	keyVar: `KEY_${path.basename(dir)}`,
	grantUsd: 200,
	cycleDay: 20,
});

const buildBudget = (over: Record<string, unknown> = {}) => ({
	fit: 5,
	headroomUsd: 20,
	settledUsd: 100,
	reservedUsd: 80,
	creditUsd: 200,
	grantUsd: 200,
	readAt: null,
	expiresOn: null,
	creditsExpired: false,
	qUsd: 4,
	running: 2,
	cycleStart: new Date(2026, 9, 20).getTime(),
	nextCycleStart: new Date(2026, 10, 20).getTime(),
	exhausted: false,
	freeAgain: "2026-11-20",
	...over,
});

describe("a seat's weekly reset, from its usage cache (#3732)", () => {
	let dir: string;
	beforeEach(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), "seat-reset-"));
	});
	afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
	const readAt = (fetchedAtMs: number, week: string, now = Date.now()) => {
		fs.writeFileSync(
			path.join(dir, ".claude.json"),
			JSON.stringify(
				buildUsageCache({ session: 10, week: 40 }, fetchedAtMs, {
					resetsAt: { week },
				}),
			),
		);
		return readSeat(dir, now).reading;
	};

	it("carries the weekly bar's reset, fresh or aged", () => {
		const now = Date.now();
		const week = new Date(now + 3 * 24 * 60 * MIN).toISOString();
		expect(readAt(now, week).weekResets).toBe(Date.parse(week));
		expect(readAt(now - 60 * MIN, week)).toMatchObject({
			week: null,
			weekResets: Date.parse(week),
		});
	});

	it("keeps the weekly percent and its time, however aged (#3767)", () => {
		const now = Date.now();
		const week = new Date(now + 3 * 24 * 60 * MIN).toISOString();
		const aged = now - 60 * MIN;
		expect(readAt(aged, week).weekRead).toEqual({
			percent: 40,
			atMs: aged,
			rolled: false,
		});
	});

	it("reads a week reset since its read as 0, rolled, and leaves the picker unread (#4106)", () => {
		const now = Date.now();
		const aged = now - 6 * 24 * 60 * MIN;
		const week = new Date(now - 2 * 24 * 60 * MIN).toISOString();
		expect(readAt(aged, week)).toMatchObject({
			week: null,
			weekFull: false,
			weekRead: { percent: 0, atMs: aged, rolled: true },
		});
	});

	it("keeps a printed figure whose reset is a date Date.parse misreads (#4106)", () => {
		const now = Date.now();
		const usageText = "Current week (all models): 40% used · resets Nov 8\n";
		expect(readSeat(dir, now, usageText).reading.weekRead).toEqual({
			percent: 40,
			atMs: now,
			rolled: false,
		});
	});

	it("reads an unreported session bar as 0, so the seat has room (#3758)", () => {
		const now = Date.now();
		fs.writeFileSync(
			path.join(dir, ".claude.json"),
			JSON.stringify(buildUsageCache({ week: 0 }, now)),
		);
		const r = readSeat(dir, now).reading;
		expect(r).toMatchObject({ week: 0, session: 0, sessionFull: false });
		expect(hasRoom(r)).toBe(true);
		const lines: string[] = [];
		expect(capSizer(dir, (l) => lines.push(l))(dir, 3)).toBe(3);
		expect(lines).toEqual([]);
	});

	it("reads a stale weekly-only seat as unread, with no room and no cap, and no fault (#3758)", () => {
		const now = Date.now();
		fs.writeFileSync(
			path.join(dir, ".claude.json"),
			JSON.stringify(buildUsageCache({ week: 0 }, now - 10 * MIN)),
		);
		const r = readSeat(dir, now).reading;
		expect(r).toMatchObject({ week: null, session: null });
		expect(hasRoom(r)).toBe(false);
		const lines: string[] = [];
		expect(capSizer(dir, (l) => lines.push(l))(dir, 3)).toBeNull();
		expect(lines).toEqual([
			`cap on ${dir} unsized: no trustworthy allowance reading`,
		]);
	});

	it("reads unread where the reset has passed", () => {
		const now = Date.now();
		const week = new Date(now - MIN).toISOString();
		expect(readAt(now - 60 * MIN, week).weekResets).toBeNull();
	});
});

describe("a seat's reading (#2606)", () => {
	let dir: string;
	beforeEach(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), "seat-bars-"));
	});
	afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
	const Ahead = "2026-10-20T00:00:00Z";
	const Passed = "2026-10-18T11:00:00Z";
	type Bar = [percent: number | null, resetsAt: string | null];
	const Stale = NOW - 60 * MIN;
	const readOn = (fetchedAtMs: number, session: Bar, week: Bar) => {
		const percents = { session: session[0], week: week[0] };
		const cache = buildUsageCache(
			Object.fromEntries(
				Object.entries(percents).filter(([, p]) => p !== null),
			),
			fetchedAtMs,
		);
		const resets: Record<string, string | null> = {
			session: session[1],
			weekly_all: week[1],
		};
		for (const l of cache.cachedUsageUtilization.utilization.limits)
			(l as { resets_at: string | null }).resets_at = resets[l.kind] ?? null;
		fs.writeFileSync(path.join(dir, ".claude.json"), JSON.stringify(cache));
		return readSeat(dir, NOW).reading;
	};
	const read = (fetchedAtMs: number, week: Bar) =>
		readOn(fetchedAtMs, [30, Ahead], week);

	it("is weekly-full on a fresh 100% week", () => {
		expect(read(NOW, [100, Ahead])).toMatchObject({
			week: 100,
			weekFull: true,
		});
	});

	it("is weekly-full on a cached 100% week whose reset is ahead, the bar still unread", () => {
		expect(read(Stale, [100, Ahead])).toEqual({
			seat: dir,
			week: null,
			session: null,
			weekFull: true,
			sessionFull: false,
			sessionResets: Ahead,
			weekResets: Date.parse(Ahead),
			readAt: Stale,
			weekRead: { percent: 100, atMs: Stale, rolled: false },
		});
	});

	it("is unread, not weekly-full, on a cached 100% whose reset has passed or will not parse", () => {
		expect(read(Stale, [100, Passed]).weekFull).toBe(false);
		expect(read(Stale, [100, null]).weekFull).toBe(false);
		expect(read(Stale, [99, Ahead]).weekFull).toBe(false);
		expect(read(Stale, [null, null]).weekFull).toBe(false);
	});

	it("carries a full 5-hour bar's reset, fresh or cached with the reset ahead", () => {
		const week: Bar = [40, Ahead];
		expect(readOn(NOW, [100, "3pm"], week)).toMatchObject({
			session: 100,
			sessionFull: true,
			sessionResets: "3pm",
		});
		expect(readOn(Stale, [100, Ahead], week)).toMatchObject({
			session: null,
			sessionFull: true,
			sessionResets: Ahead,
		});
		expect(readOn(Stale, [100, Passed], week)).toMatchObject({
			session: null,
			sessionFull: false,
		});
	});

	describe("through decideTick", () => {
		const tickOn = (session: Bar, week: Bar) =>
			decideTick({
				now: NOW,
				mode: "normal" as const,
				runFrom: NOW - 60 * MIN,
				stopRequested: false,
				frontier: [],
				retroBundles: [],
				running: [],
				freeSlots: 2,
				seats: [{ ...readOn(Stale, session, week), fits: null }],
				history: [],
				lastActAt: {},
			});

		it("waits out a locked seat's cached 100% week whose reset is ahead", () => {
			expect(tickOn([30, Ahead], [100, Ahead])).toMatchObject({
				planWait: { resets: Date.parse(Ahead) },
			});
		});

		it("waits, unread, on a cached 100% week whose reset has passed", () => {
			expect(tickOn([30, Ahead], [100, Passed])).toMatchObject({
				idle: { reason: "no plan has room right now", detail: "" },
			});
		});

		it("names a locked seat's cached 5-hour wait and its reset", () => {
			expect(tickOn([100, Ahead], [40, Ahead])).toMatchObject({
				idle: {
					reason: "the 5-hour bar is full on",
					detail: ` ${dir} until its 5-hour reset ${Ahead}`,
				},
			});
		});
	});
});

function sizedRead(
	readings: ReturnType<typeof buildSeat>[],
	slots: number,
	sizeOf: (s: string, members: number) => number | null,
) {
	const probed: string[][] = [];
	const { seats } = readSizedSeats(slots, {
		read: () => readings,
		probe: (stale: string[]) => {
			probed.push(stale);
			return { usage: new Map(stale.map((s) => [s, ""])), probes: [] };
		},
		sizeOf,
		launchSeat: null,
		typedSeat: null,
		barred: new Set<string>(),
		tries: NO_TRIES,
		loggedOut: {},
	});
	return { probed, seats };
}

describe("the seats due a read for the panel's figures (#4060)", () => {
	const hourMs = 3_600_000;
	const dayMs = 24 * hourMs;
	const unreported = {
		percent: null,
		severity: null,
		resetsAt: null,
		fetchedAtMs: null,
		trust: "unreported" as const,
	};
	const barsOf = (percent: number | null, ago: number, resets: number) => {
		const isFresh = percent !== null && ago < 5 * 60_000 && resets > NOW;
		return {
			session: unreported,
			weekly_all: {
				percent,
				severity: null,
				resetsAt: new Date(resets).toISOString(),
				fetchedAtMs: percent === null ? null : NOW - ago,
				trust: isFresh ? ("fresh" as const) : ("stale" as const),
			},
		};
	};
	const due = (
		bars: ReturnType<typeof barsOf>,
		{ tried, ran = false }: { tried?: number; ran?: boolean } = {},
	) =>
		seatsDueRead(["s"], {
			barsOf: () => bars,
			triedAt: tried === undefined ? {} : { s: tried },
			loggedOut: {},
			hasRunSince: () => ran,
			now: NOW,
		});

	it("reads a seat past its reset, behind a fresh seat with room", () => {
		expect(
			seatsDueRead(["ahead", "behind"], {
				barsOf: (s) =>
					s === "ahead"
						? barsOf(10, 60_000, NOW + dayMs)
						: barsOf(100, 6 * dayMs, NOW - dayMs),
				triedAt: {},
				loggedOut: {},
				hasRunSince: () => false,
				now: NOW,
			}),
		).toEqual(["behind"]);
	});

	const isDueAfterLogout = (
		bars: ReturnType<typeof barsOf>,
		shape: "blanked" | "signed-in",
	) =>
		withSeatDir((seat) => {
			writeCredentials(seat, shape, NOW);
			return (
				seatsDueRead([seat], {
					barsOf: () => bars,
					triedAt: { [seat]: NOW - MIN },
					loggedOut: { [seat]: NOW - 30 * MIN },
					hasRunSince: () => false,
					now: NOW,
				}).length === 1
			);
		});

	it.each([
		["unread", barsOf(null, 0, NOW + dayMs)],
		["stale", barsOf(40, hourMs, NOW + dayMs)],
	])(
		"reads a logged-out seat whose week is %s once its credentials hold a new login (#8551)",
		(_week, bars) => {
			expect(isDueAfterLogout(bars, "blanked")).toBe(false);
			expect(isDueAfterLogout(bars, "signed-in")).toBe(true);
		},
	);

	it.each([
		["at 100% before its reset", barsOf(100, dayMs, NOW + hourMs)],
		["fresh", barsOf(40, 60_000, NOW + dayMs)],
	])(
		"leaves a signed-in seat whose week is %s unread (#8551)",
		(_week, bars) => {
			expect(isDueAfterLogout(bars, "signed-in")).toBe(false);
		},
	);

	it("gives a seat at 100% before its reset no probe, however old or busy", () => {
		expect(due(barsOf(100, 6 * dayMs, NOW + hourMs), { ran: true })).toEqual(
			[],
		);
	});

	it("reads a seat with nothing run on it once in 24 hours", () => {
		const reset = NOW + 3 * dayMs;
		expect(due(barsOf(40, dayMs - hourMs, reset))).toEqual([]);
		expect(due(barsOf(40, dayMs, reset))).toEqual(["s"]);
	});

	it("reads sooner where a session ran since the last read", () => {
		expect(due(barsOf(40, hourMs, NOW + dayMs), { ran: true })).toEqual(["s"]);
	});

	it("asks nothing of a fresh reading, which a probe would only find cached", () => {
		expect(due(barsOf(40, 60_000, NOW + dayMs), { ran: true })).toEqual([]);
	});

	it("retries a failed probe under the same limit", () => {
		const stale = barsOf(100, 6 * dayMs, NOW - 2 * hourMs);
		expect(due(stale)).toEqual(["s"]);
		expect(due(stale, { tried: NOW - hourMs })).toEqual([]);
		expect(due(stale, { tried: NOW - hourMs, ran: true })).toEqual(["s"]);
		expect(due(stale, { tried: NOW - dayMs })).toEqual(["s"]);
	});

	it("reads an unread seat, under the same limit", () => {
		const unread = barsOf(null, 0, NOW + dayMs);
		expect(due(unread)).toEqual(["s"]);
		expect(due(unread, { tried: NOW - hourMs })).toEqual([]);
	});

	it("stamps a probe that ran, failed or not, and never one that found the cache fresh", () => {
		expect(
			seatTriedAfter(
				{ old: 1, cachedSeat: 2 },
				[
					{ seat: "stopped", outcome: "stopped" },
					{ seat: "timed", outcome: "timed-out" },
					{ seat: "cachedSeat", outcome: "cached" },
				],
				NOW,
			),
		).toEqual({ old: 1, cachedSeat: 2, stopped: NOW, timed: NOW });
	});

	it("reads an unmoved probe once more per cache stamp, then keeps the daily limit (#4075)", () => {
		const unmoved = [
			{ seat: "s", outcome: "finished (stamp unmoved)", stampMs: 5 },
		];
		const once = seatTriedAfter({ s: 4 }, unmoved, NOW);
		expect(once).toEqual({ s: 6 });
		expect(seatTriedAfter(once, unmoved, NOW)).toEqual({ s: NOW });
	});

	it("marks a finished probe that printed its week with the stamp at or before its start", () => {
		const outcomeOf = (printedWeek: boolean, stampMs: number | null) =>
			probeOutcome("finished", { printedWeek, stampMs, startMs: NOW });
		expect(outcomeOf(true, NOW)).toBe("finished (stamp unmoved)");
		expect(outcomeOf(true, null)).toBe("finished (stamp unmoved)");
		expect(outcomeOf(true, NOW + 1)).toBe("finished");
		expect(outcomeOf(false, NOW - 1)).toBe("finished");
		expect(
			probeOutcome("timed-out", {
				printedWeek: true,
				stampMs: 0,
				startMs: NOW,
			}),
		).toBe("timed-out");
	});
});

describe("which seats are refreshed", () => {
	const probedOn = (readings: ReturnType<typeof buildSeat>[]) =>
		sizedRead(readings, 2, () => 1).probed;

	it("refreshes a stale seat ahead of a fresh one, so failover keeps order", () => {
		expect(
			probedOn([buildSeat("a", null, null), buildSeat("b", 10, 10)]),
		).toEqual([["a"]]);
	});

	it("reads a stale seat behind a full one rather than waiting on it", () => {
		expect(
			probedOn([buildSeat("a", 100, 10), buildSeat("b", null, 5)]),
		).toEqual([["b"]]);
	});

	it("refreshes nothing past a seat past the cap's threshold but under 100% (#2278)", () => {
		expect(
			probedOn([buildSeat("a", 98, 10), buildSeat("b", null, null)]),
		).toEqual([]);
	});

	it("passes a seat full on a cached bar unread (#2606)", () => {
		expect(
			probedOn([
				{ ...buildSeat("a", null, null), weekFull: true },
				{ ...buildSeat("b", null, null), sessionFull: true },
				buildSeat("c", null, null),
			]),
		).toEqual([["c"]]);
	});
});

describe("which seats the cap is sized on (#2278)", () => {
	const sizer = (answers: Record<string, number | null>) => {
		const asked: string[] = [];
		const sizeOf = (s: string, members: number) => {
			asked.push(`${s}:${members}`);
			return answers[s] ?? null;
		};
		return { asked, sizeOf };
	};

	it("sizes seats with room in order up to the first that sizes", () => {
		const { asked, sizeOf } = sizer({ b: 1, c: 2 });
		const out = sizedRead(
			[buildSeat("a", 100, 10), buildSeat("b", 98, 10), buildSeat("c", 10, 10)],
			3,
			sizeOf,
		).seats;
		expect(asked).toEqual(["b:3"]);
		expect(out.map((s: { fits: number | null }) => s.fits)).toEqual([
			null,
			1,
			null,
		]);
	});

	it("falls through a seat the cap sizes 0 to the next with room (#2432)", () => {
		const { asked, sizeOf } = sizer({ a: 0, b: 2 });
		const out = sizedRead(
			[buildSeat("a", 98, 10), buildSeat("b", 10, 10), buildSeat("c", 10, 10)],
			2,
			sizeOf,
		).seats;
		expect(asked).toEqual(["a:2", "b:2"]);
		expect(out.map((s: { fits: number | null }) => s.fits)).toEqual([
			0,
			2,
			null,
		]);
	});

	it("moves past a seat whose cap cannot be sized", () => {
		const { asked, sizeOf } = sizer({ b: 2 });
		sizedRead([buildSeat("a", 98, 10), buildSeat("b", 10, 10)], 2, sizeOf);
		expect(asked).toEqual(["a:2", "b:2"]);
	});

	it("sizes nothing with no slot free", () => {
		const { asked, sizeOf } = sizer({ a: 1 });
		const out = sizedRead([buildSeat("a", 98, 10)], 0, sizeOf).seats;
		expect(asked).toEqual([]);
		expect(out[0].fits).toBe(0);
	});
});

describe("a tick's seat read past a seat sized 0 (#2432)", () => {
	function io(probeReads = true) {
		const probed: string[][] = [];
		const asked: string[] = [];
		return {
			probed,
			asked,
			read: (usage: Map<string, string>) => [
				buildSeat("a", 98, 10),
				probeReads && usage.has("b")
					? buildSeat("b", 10, 10)
					: buildSeat("b", null, null),
			],
			probe: (seats: string[]) => {
				probed.push(seats);
				return {
					usage: new Map(seats.map((s) => [s, ""])),
					probes: seats.map((s) => ({ seat: s, outcome: "refreshed" })),
				};
			},
			sizeOf: (s: string, members: number) => {
				asked.push(`${s}:${members}`);
				return s === "a" ? 0 : 2;
			},
			launchSeat: null,
			typedSeat: null,
			barred: new Set<string>(),
			tries: NO_TRIES,
			loggedOut: {},
		};
	}

	it("probes the stale seat behind it once and sizes each seat once", () => {
		const fake = io();
		const out = readSizedSeats(2, fake);
		expect(fake.probed).toEqual([["b"]]);
		expect(fake.asked).toEqual(["a:2", "b:2"]);
		expect(out.seats.map((s: { fits: number | null }) => s.fits)).toEqual([
			0, 2,
		]);
		expect(out.probes).toEqual([{ seat: "b", outcome: "refreshed" }]);
	});

	it("probes a seat whose probe fails no second time", () => {
		const fake = io(false);
		const out = readSizedSeats(2, fake);
		expect(fake.probed).toEqual([["b"]]);
		expect(out.seats[1]).toMatchObject({ week: null, fits: null });
	});

	it("probes and sizes nothing with no slot free", () => {
		const fake = io();
		readSizedSeats(0, fake);
		expect(fake.probed).toEqual([]);
		expect(fake.asked).toEqual([]);
	});
});

describe("the walk's read of the plan last typed on (#8686)", () => {
	const walk = (typedSeat: string | null, triedMs?: number) => {
		const probed: string[] = [];
		readSizedSeats(1, {
			read: () => [
				buildSeat("a", 10, 10),
				buildSeat("b", null, null),
				buildSeat("c", null, null),
			],
			probe: (stale: string[]) => {
				probed.push(...stale);
				return { usage: new Map(stale.map((s) => [s, ""])), probes: [] };
			},
			sizeOf: () => 1,
			launchSeat: "a",
			typedSeat,
			barred: new Set<string>(),
			tries: {
				triedAt: triedMs === undefined ? {} : { b: NOW - triedMs },
				now: NOW,
			},
			loggedOut: {},
		});
		return probed;
	};

	it("reads it where a plan before it has room, and no other unread plan", () => {
		expect(walk("b")).toEqual(["b"]);
		expect(walk(null)).toEqual([]);
	});

	it("waits out a recent failed try", () => {
		expect(walk("b", 1000)).toEqual([]);
	});
});

describe("the launch walk's retry of a seat whose probe failed (#4074)", () => {
	function walk(triedMs?: number) {
		const probed: string[][] = [];
		const { seats } = readSizedSeats(1, {
			read: () => [buildSeat("a", null, null), buildSeat("b", 10, 10)],
			probe: (stale: string[]) => {
				probed.push(stale);
				return { usage: new Map(stale.map((s) => [s, ""])), probes: [] };
			},
			sizeOf: () => 1,
			launchSeat: null,
			typedSeat: null,
			barred: new Set<string>(),
			tries: {
				triedAt: triedMs === undefined ? {} : { a: NOW - triedMs },
				now: NOW,
			},
			loggedOut: {},
		});
		return { probed, seats };
	}

	it("passes over a seat tried under STALE_MS ago, falling through to the seat behind", () => {
		const { probed, seats } = walk(MIN);
		expect(probed).toEqual([]);
		expect(seats.map((s: { fits: number | null }) => s.fits)).toEqual([
			null,
			1,
		]);
	});

	it("probes it once that try is STALE_MS old, or where it was never tried", () => {
		expect(walk(STALE_MS).probed).toEqual([["a"]]);
		expect(walk().probed).toEqual([["a"]]);
	});
});

describe("a logged-out plan seat (#5940)", () => {
	it("is recorded at its first logged-out probe and cleared by a probe that ran", () => {
		const out = loggedOutAfter({}, [{ seat: "a", outcome: "logged-out" }], NOW);
		expect(out).toEqual({ a: NOW });
		expect(
			loggedOutAfter(out, [{ seat: "a", outcome: "logged-out" }], NOW + MIN),
		).toEqual({ a: NOW });
		expect(
			loggedOutAfter(out, [{ seat: "a", outcome: "timed-out" }], NOW + MIN),
		).toEqual({ a: NOW });
		expect(
			loggedOutAfter(out, [{ seat: "a", outcome: "stopped" }], NOW + MIN),
		).toEqual({});
	});

	it("is cleared with no probe by a login its credentials took after the logout (#8551)", () => {
		withSeatDir((seat) => {
			const out = { [seat]: NOW };
			writeCredentials(seat, "signed-in", NOW - MIN);
			expect(loggedOutAfter(out, [], NOW + 5 * MIN)).toEqual(out);
			writeCredentials(seat, "signed-in", NOW + MIN);
			expect(loggedOutAfter(out, [], NOW + 5 * MIN)).toEqual({});
			const refused = loggedOutAfter(
				out,
				[{ seat, outcome: "logged-out" }],
				NOW + 5 * MIN,
			);
			expect(refused).toEqual({ [seat]: NOW + 5 * MIN });
			expect(loggedOutAfter(refused, [], NOW + 10 * MIN)).toEqual(refused);
		});
	});

	it("is recorded from its blanking time where its credentials were blanked before the probe (#8187)", () => {
		const blankedAt = NOW - 30 * MIN;
		withSeatDir((seat) => {
			writeCredentials(seat, "blanked", blankedAt);
			expect(
				loggedOutAfter({}, [{ seat, outcome: "logged-out" }], NOW),
			).toEqual({ [seat]: blankedAt });
		});
	});

	it("reads with no fit, so nothing launches on it, while a probe still retries it", () => {
		const probed: string[][] = [];
		const asked: string[] = [];
		const { seats } = readSizedSeats(1, {
			read: () => [buildSeat("a", null, null), buildSeat("b", 10, 10)],
			probe: (stale: string[]) => {
				probed.push(stale);
				return {
					usage: new Map(stale.map((s) => [s, ""])),
					probes: stale.map((s) => ({ seat: s, outcome: "logged-out" })),
				};
			},
			sizeOf: (s: string) => {
				asked.push(s);
				return 1;
			},
			launchSeat: null,
			typedSeat: null,
			barred: new Set<string>(),
			tries: NO_TRIES,
			loggedOut: { b: NOW - MIN },
		});
		expect(probed).toEqual([["a"]]);
		expect(asked).toEqual([]);
		expect(seats).toMatchObject([
			{ seat: "a", loggedOut: true, fits: 0 },
			{ seat: "b", loggedOut: true, fits: 0 },
		]);
	});

	it("is logged once as it logs out and once as it signs in again", () => {
		const home = process.env.HOME || os.homedir();
		const s = path.join(home, ".claude2");
		expect(buildLoggedOutLines({}, { [s]: NOW })).toEqual([
			expect.stringMatching(
				/^~\/\.claude2: logged out — sign it in with `node \S*claude-sign-in\.mts --config-dir ~\/\.claude2 --account <its Claude account>`$/,
			),
		]);
		expect(buildLoggedOutLines({ [s]: NOW }, { [s]: NOW })).toEqual([]);
		expect(buildLoggedOutLines({ [s]: NOW }, {})).toEqual([
			"~/.claude2: signed in again",
		]);
	});
});

describe("a move's seat reading (#3734)", () => {
	it("probes and sizes every seat with room, past the first, the move passing its own seat over", () => {
		const probed: string[][] = [];
		const asked: string[] = [];
		const { seats } = readSizedSeats(1, {
			read: (usage: Map<string, string>) => [
				buildSeat("own", 10, 10),
				usage.has("other")
					? buildSeat("other", 10, 10)
					: buildSeat("other", null, null),
			],
			probe: (stale: string[]) => {
				probed.push(stale);
				return { usage: new Map(stale.map((s) => [s, ""])), probes: [] };
			},
			sizeOf: (s: string) => {
				asked.push(s);
				return 1;
			},
			launchSeat: "own",
			typedSeat: null,
			barred: new Set<string>(),
			tries: NO_TRIES,
			loggedOut: {},
			sizeAll: true,
		});
		expect(probed).toEqual([["other"]]);
		expect(asked.sort()).toEqual(["other", "own"]);
		expect(seats.map((s: { fits: number | null }) => s.fits)).toEqual([1, 1]);
	});
});

describe("a tick's seat read in launch order (#3740)", () => {
	it("probes and sizes the chosen plan first, though it is last in the seat file and stale", () => {
		const probed: string[][] = [];
		const asked: string[] = [];
		const out = readSizedSeats(2, {
			read: (usage: Map<string, string>) => [
				buildSeat("a", 10, 10),
				usage.has("b") ? buildSeat("b", 10, 10) : buildSeat("b", null, null),
			],
			probe: (seats: string[]) => {
				probed.push(seats);
				return { usage: new Map(seats.map((s) => [s, ""])), probes: [] };
			},
			sizeOf: (s: string) => {
				asked.push(s);
				return 2;
			},
			launchSeat: "b",
			typedSeat: null,
			barred: new Set<string>(),
			tries: NO_TRIES,
			loggedOut: {},
		});
		expect(probed).toEqual([["b"]]);
		expect(asked).toEqual(["b"]);
		expect(out.seats.map((s: { seat: string }) => s.seat)).toEqual(["b", "a"]);
	});
});

describe("the cap's launch count (#2278)", () => {
	let dir: string;
	beforeEach(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), "seat-cap-"));
		vi.stubEnv("HOME", dir);
		const table = path.join(dir, "table.json");
		fs.writeFileSync(
			table,
			JSON.stringify({
				n: 1,
				meanUsd: 100,
				quantilesUsd: [1, 100, 300],
				tailRemainderUsd: 5,
				landedByHours: [[1, 1]],
			}),
		);
		vi.stubEnv("WFC_SESSION_COST_TABLE", table);
	});
	afterEach(() => {
		vi.unstubAllEnvs();
		fs.rmSync(dir, { recursive: true, force: true });
	});
	const seatAt = (name: string, week: number) => {
		const seatDir = path.join(dir, name);
		fs.mkdirSync(seatDir);
		const now = Date.now();
		fs.writeFileSync(
			path.join(seatDir, ".claude.json"),
			JSON.stringify(
				buildUsageCache({ session: 10, week }, now, {
					resetsAt: { week: new Date(now + 2 * 24 * 60 * MIN).toISOString() },
				}),
			),
		);
		return seatDir;
	};
	const oneRunning = () =>
		vi.fn(() => ({
			agents: [{ sessionId: "s-1", state: "running", startedAt: Date.now() }],
		}));
	const sizerWith = (readAgents: () => unknown) => {
		const lines: string[] = [];
		const sizeOf = capSizer(
			dir,
			(l) => lines.push(l),
			readAgents as Parameters<typeof capSizer>[2],
		);
		return { sizeOf, lines };
	};

	it("launches the whole set below both ceilings, reading no listing", () => {
		const readAgents = oneRunning();
		const { sizeOf, lines } = sizerWith(readAgents);
		expect(sizeOf(seatAt("s", 10), 2)).toBe(2);
		expect(lines).toEqual([]);
		expect(readAgents).not.toHaveBeenCalled();
	});

	it("reads a launch that is the floor's member alone as 0, the running session read off the listing it is handed (#2432)", () => {
		const readAgents = oneRunning();
		const { sizeOf, lines } = sizerWith(readAgents);
		expect(sizeOf(seatAt("s", AT_WEEK_CEILING), 2)).toBe(0);
		expect(lines).toEqual([]);
		expect(readAgents).toHaveBeenCalledOnce();
	});

	it("reads a sizing that throws as a fault, sized null, rather than ending the reader", () => {
		const { sizeOf, lines } = sizerWith(() => {
			throw new Error("boom");
		});
		const s = seatAt("s", AT_WEEK_CEILING);
		expect(sizeOf(s, 2)).toBeNull();
		expect(lines).toEqual([
			`fault: cap on ${s} unsized: sizing threw: Error: boom`,
		]);
	});

	it("hands the caller's note a cap it cannot size, as a fault, and sizes it null", () => {
		const lines: string[] = [];
		expect(capSizer(undefined, (l) => lines.push(l))(dir, 1)).toBeNull();
		expect(lines).toEqual([
			`fault: cap on ${dir} unsized: the loop serves no checkout to size it in`,
		]);
	});

	it("reads a checkout with no cost table as a fault, not a full seat, naming allowance.js's own why (#2937)", () => {
		const s = seatAt("s", AT_WEEK_CEILING);
		vi.stubEnv("WFC_SESSION_COST_TABLE", path.join(dir, "no-such-table.json"));
		const lines: string[] = [];
		expect(capSizer(dir, (l) => lines.push(l))(s, 1)).toBeNull();
		expect(lines).toEqual([
			expect.stringMatching(
				new RegExp(
					`^fault: cap on ${s} unsized: the session cost table is unreadable — build it: \\S+ \\S+measure-session-cost\\.js --write$`,
				),
			),
		]);
	});

	it("sizes on the inputs dispatch-sessions.js's cap call passes: the members and the two thresholds", () => {
		const sh = fs.readFileSync(
			path.join(__dirname, "dispatch-sessions.js"),
			"utf8",
		);
		const call = sh.match(/"allowance\.js",\s*\[([\s\S]*?)\]/);
		expect(call).not.toBeNull();
		expect(
			[...String(call?.[1]).matchAll(/"(--[a-z-]+)"/g)]
				.map((m) => m[1])
				.filter((a) => a !== "--json"),
		).toEqual(["--cap", "--session-threshold", "--week-threshold"]);
	});

	describe("through decideTick, a seat that fits only the floor's member", () => {
		const sizedOn = (weeks: Record<string, number>) => {
			const dirs = Object.fromEntries(
				Object.entries(weeks).map(([name, week]) => [name, seatAt(name, week)]),
			);
			const { sizeOf, lines } = sizerWith(oneRunning());
			const sized: number[] = [];
			const { seats } = readSizedSeats(2, {
				read: () =>
					Object.entries(weeks).map(([name, week]) =>
						buildSeat(dirs[name], week, 10),
					),
				probe: (stale: string[]) => ({
					usage: new Map(stale.map((s) => [s, ""])),
					probes: [],
				}),
				sizeOf: (s: string, members: number) => {
					sized.push(members);
					return sizeOf(s, members);
				},
				launchSeat: null,
				typedSeat: null,
				barred: new Set<string>(),
				tries: NO_TRIES,
				loggedOut: {},
			});
			expect(lines).toEqual([]);
			expect(new Set(sized)).toEqual(new Set([2]));
			return { seats, dirs };
		};
		const tick = (seats: ReturnType<typeof sizedOn>["seats"]) =>
			decideTick({
				now: NOW,
				mode: "away" as const,
				runFrom: NOW - 4 * 60 * MIN,
				stopRequested: false,
				frontier: [1, 2, 3].map((number) => buildRow("wfc", number)),
				retroBundles: [],
				running: [],
				freeSlots: 2,
				seats,
				history: [],
				lastActAt: {},
			});

		it("launches on the next seat with room", () => {
			const { seats, dirs } = sizedOn({ s1: AT_WEEK_CEILING, s2: 10 });
			expect(tick(seats)).toMatchObject({
				launches: [{ seat: dirs.s2 }, { seat: dirs.s2 }],
			});
		});

		it("waits without stopping where every seat with room fits only the floor", () => {
			const d = tick(
				sizedOn({ s1: AT_WEEK_CEILING, s2: AT_WEEK_CEILING }).seats,
			);
			expect(d).not.toHaveProperty("stop");
			expect(d).toMatchObject({
				launches: [],
				idle: { reason: "no plan has room right now", detail: "" },
			});
		});
	});
});

describe("dispatch's cap thresholds", () => {
	it("reads the variables dispatch-sessions.js reads", () => {
		expect(
			ceilingsOf({
				WFC_DISPATCH_WEEK_CEILING: "80",
				WFC_DISPATCH_SESSION_CEILING: "70",
			}),
		).toEqual({ week: 80, session: 70 });
	});

	it("keeps the defaults for a garbled override, so the ceiling still trips", () => {
		expect(
			ceilingsOf({
				WFC_DISPATCH_WEEK_CEILING: "8o",
				WFC_DISPATCH_SESSION_CEILING: "-5",
			}),
		).toEqual(DEFAULT_CEILINGS);
	});
});

describe("sizeResumeSeats (#3895)", () => {
	const buildReading = (name: string, fits: number | null, week = 10) => ({
		seat: name,
		week,
		session: 10,
		weekFull: week >= 100,
		sessionFull: false,
		sessionResets: null,
		weekResets: null,
		readAt: NOW,
		weekRead: { percent: null, atMs: null },
		fits,
	});
	const buildDue = (name: string, keyVar?: string) => ({
		jobId: `on-${name}`,
		...seatIdOf({ seat: name, keyVar }),
		root: "wfc",
		at: NOW,
		line: "held",
	});
	const size = (
		seats: ReturnType<typeof buildReading>[],
		resumable: (ReturnType<typeof buildDue> & { parked?: true })[],
		slots = 2,
		typedSeat: string | null = null,
	) => {
		const read: string[] = [];
		const out = sizeResumeSeats(seats, resumable, slots, {
			sizeOf: (name, members) => {
				read.push(`${name}/${members}`);
				return 1;
			},
			typedSeat,
		});
		return { read, fits: out.map((s) => s.fits) };
	};

	it("sizes no plan seat for a resume due on an overflow seat on its dir (#4147)", () => {
		expect(
			size(
				[buildReading("a", 3), buildReading("b", null)],
				[buildDue("b", "K2")],
			),
		).toEqual({ read: [], fits: [3, null] });
	});

	it("sizes the seat typed on for a parked resume, which may move there", () => {
		const seats = [buildReading("a", 3), buildReading("b", null)];
		expect(size(seats, [{ ...buildDue("a"), parked: true }], 2, "b")).toEqual({
			read: ["b/2"],
			fits: [3, 1],
		});
		expect(size(seats, [buildDue("a")], 2, "b").read).toEqual([]);
	});

	it("sizes a seat behind the first that has a resume due", () => {
		expect(
			size([buildReading("a", 3), buildReading("b", null)], [buildDue("b")]),
		).toEqual({
			read: ["b/2"],
			fits: [3, 1],
		});
	});

	it("sizes the next seat where the resumes take every fit before it", () => {
		expect(
			size(
				[
					buildReading("a", 1),
					buildReading("b", null),
					buildReading("c", null),
				],
				[buildDue("a")],
			),
		).toEqual({ read: ["b/2"], fits: [1, 1, null] });
	});

	it("sizes nothing behind a seat with a fit to spare", () => {
		expect(
			size([buildReading("a", 2), buildReading("b", null)], [buildDue("a")]),
		).toEqual({
			read: [],
			fits: [2, null],
		});
	});

	it("leaves a seat with no room unsized, due or not", () => {
		expect(size([buildReading("a", null, 100)], [buildDue("a")])).toEqual({
			read: [],
			fits: [null],
		});
	});

	it("reads no cap with no resume due or no slot free", () => {
		expect(size([buildReading("a", null)], []).read).toEqual([]);
		expect(size([buildReading("a", null)], [buildDue("a")], 0).read).toEqual(
			[],
		);
	});
});

describe("each overflow seat's reading", () => {
	const buildList = (...overflow: ReturnType<typeof buildOverflowSeat>[]) => ({
		seats: [{ dir: "/s/plan", kind: "plan" as const }, ...overflow],
		errors: [],
	});
	const both = buildList(buildOverflowSeat("/s/x"), buildOverflowSeat("/s/y"));
	const first = buildList(buildOverflowSeat("/s/x"));

	it("reads no budget while a plan seat is not weekly-full", () => {
		const read: string[] = [];
		const out = overflowReadings(
			both,
			[planSeat("a", true), planSeat("b", false)],
			(s) => {
				read.push(s.dir);
				return buildBudget();
			},
		);
		expect(read).toEqual([]);
		expect(out.map((o) => o.fits)).toEqual([null, null]);
	});

	it("gives each seat's fit and headroom once every plan seat is weekly-full", () => {
		const fits = [3, 0];
		const out = overflowReadings(both, [planSeat("a", true)], () =>
			buildBudget({ fit: fits.shift() }),
		);
		const read = { headroomUsd: 20, spentUntil: null, why: null };
		expect(out).toEqual([
			{ seat: "/s/x", keyVar: "KEY_x", fits: 3, ...read },
			{ seat: "/s/y", keyVar: "KEY_y", fits: 0, ...read },
		]);
	});

	it("marks a key spent until its cycle ends where refused for credit or settled past one reservation", () => {
		const until = "2026-11-20";
		for (const b of [
			buildBudget({ fit: 0, exhausted: true }),
			buildBudget({ fit: 0, settledUsd: 197, reservedUsd: 0, headroomUsd: 3 }),
		])
			expect(
				overflowReadings(first, [planSeat("a", true)], () => b)[0],
			).toMatchObject({ fits: 0, spentUntil: until });
	});

	it("passes an unread budget's reason on", () => {
		expect(
			overflowReadings(first, [planSeat("a", true)], () => ({
				why: "the session cost table is unreadable",
			})),
		).toEqual([
			{
				seat: "/s/x",
				keyVar: "KEY_x",
				fits: null,
				spentUntil: null,
				why: "the session cost table is unreadable",
			},
		]);
	});

	it("reads a seat file that refuses as one unread seat, so the tick waits on it", () => {
		const out = overflowReadings(
			{ seats: [], errors: ["refill-seats:2: missing cycle-day="] },
			[planSeat("a", true)],
			() => buildBudget(),
		);
		expect(out).toEqual([
			{
				seat: null,
				fits: null,
				spentUntil: null,
				why: "it refuses: refill-seats:2: missing cycle-day=",
			},
		]);
	});
});

describe("a spent key anchored to a Console reading", () => {
	it("waits on a newer reading, not on the cycle day", () => {
		const dir = "/h/.claude3";
		const [reading] = overflowReadings(
			{ seats: [buildOverflowSeat(dir)], errors: [] },
			[{ weekFull: true } as never],
			() =>
				buildBudget({
					readAt: 1,
					creditUsd: 2,
					settledUsd: 0,
					freeAgain: "a newer Console reading",
				}) as never,
		);
		expect(reading.spentUntil).toBe("a newer Console reading");
	});
});

describe("the reads both callers share (#4218)", () => {
	let dir: string;
	beforeEach(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), "seat-read-"));
	});
	afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

	it("reads a seat's bars and its reading off them, the cache alone with no printed /usage", () => {
		const now = Date.now();
		fs.writeFileSync(
			path.join(dir, ".claude.json"),
			JSON.stringify(buildUsageCache({ session: 10, week: 40 }, now)),
		);
		const { bars, reading } = readSeat(dir, now);
		expect(bars).toEqual(readAllowance({ configDir: dir, now }));
		expect(reading).toMatchObject({ seat: dir, week: 40, session: 10 });
	});
});

describe("sizeParkerSeats (#3669, #4147)", () => {
	const buildReading = (name: string, fits: number | null, week = 10) => ({
		...buildSeat(name, week, 10),
		fits,
	});
	const buildParker = (name: string, keyVar?: string) => ({
		root: "wfc",
		number: 5,
		sessionId: "s-5",
		job: { ...seatIdOf({ seat: name, keyVar }), jobId: "j5", cwd: "wfc" },
		resumeCwd: "wfc",
	});
	const size = (
		seats: ReturnType<typeof buildReading>[],
		parkers: ReturnType<typeof buildParker>[],
		typedSeat: string | null = null,
	) => {
		const read: string[] = [];
		const out = sizeParkerSeats(
			seats,
			parkers,
			(name, members) => {
				read.push(`${name}/${members}`);
				return 1;
			},
			typedSeat,
		);
		return { read, fits: out.map((s) => s.fits) };
	};

	it("sizes a parker's seat with room and no cap for one resume, as a plan seat's", () => {
		expect(
			size([buildReading("a", 3), buildReading("b", null)], [buildParker("b")]),
		).toEqual({
			read: ["b/1"],
			fits: [3, 1],
		});
	});

	it("sizes the seat typed on, which a parked session may move to", () => {
		expect(
			size(
				[buildReading("a", 3), buildReading("b", null)],
				[buildParker("a")],
				"b",
			),
		).toEqual({ read: ["b/1"], fits: [3, 1] });
	});

	it("reads none of a plan seat's cap for a marker naming an overflow key on its dir (#4147)", () => {
		expect(
			size(
				[buildReading("a", 3), buildReading("b", null)],
				[buildParker("b", "K2")],
			),
		).toEqual({ read: [], fits: [3, null] });
	});

	it("leaves a parker's seat with no room, or one sized already, as it reads", () => {
		expect(
			size(
				[buildReading("a", 3), buildReading("b", null, FULL)],
				[buildParker("a"), buildParker("b")],
			),
		).toEqual({ read: [], fits: [3, null] });
	});
});

describe("the launch walk past a plan it cannot launch on (#8686)", () => {
	const walk = (
		b: ReturnType<typeof buildSeat>,
		{ barred = [], fits = 2 }: { barred?: string[]; fits?: number | null },
	) => {
		const probed: string[] = [];
		const { seats } = readSizedSeats(1, {
			read: (usage: Map<string, string>) => [
				buildSeat("a", 10, 10),
				usage.has("b") ? buildSeat("b", 20, 20) : b,
			],
			probe: (stale: string[]) => {
				probed.push(...stale);
				return { usage: new Map(stale.map((s) => [s, ""])), probes: [] };
			},
			sizeOf: (seat: string) => (seat === "a" ? fits : 3),
			launchSeat: "a",
			typedSeat: null,
			barred: new Set(barred),
			tries: NO_TRIES,
			loggedOut: {},
		});
		return {
			probed,
			fits: seats.map((s: { fits: number | null }) => s.fits),
		};
	};
	const Read = buildSeat("b", 20, 20);
	const Stale = buildSeat("b", null, null);

	it("sizes the plan behind a barred one, probing it where stale", () => {
		expect(walk(Read, { barred: ["a"] })).toEqual({ probed: [], fits: [2, 3] });
		expect(walk(Stale, { barred: ["a"] })).toEqual({
			probed: ["b"],
			fits: [2, 3],
		});
	});

	it("goes on to a stale plan behind one it cannot size", () => {
		expect(walk(Stale, { fits: null })).toEqual({
			probed: ["b"],
			fits: [null, 3],
		});
	});

	it("stops at the first plan where it can launch", () => {
		expect(walk(Stale, {})).toEqual({ probed: [], fits: [2, null] });
	});
});
