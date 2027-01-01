import { describe, expect, it } from "vitest";
import type { SizedSeat } from "./refill-decide.js";
import {
	buildIdleText,
	buildLimitCapText,
	buildLoopWait,
	decideTick,
	FULL,
	isFrontierDependent,
	isUntrustedSkip,
	pickMoveSeat,
	readParkers,
} from "./refill-decide.js";
import { buildRow, ticked } from "./refill-loop-fixture.ts";

const buildIdle = (reason: string, detail = "") => ({ reason, detail });

import { mergeFrontiers } from "./frontier-order.js";
import { buildRowPrompt } from "./unclosed-launch.js";

const verifyPrompt1 = buildRowPrompt(
	{ root: "wfc", number: 1, takes: ["implement"] },
	[
		{
			root: "wfc",
			issues: [1],
			prompt: "/implement 1",
			finishedAt: 1,
			acts: { commit: 1 },
		},
	],
);

const NOW = Date.parse("2026-10-18T12:00:00Z");
const HOUR = 60 * 60 * 1000;
const LIMIT_PARK_CAP = 2;

const buildSeat = (
	name: string,
	week: number | null,
	session: number | null,
	fits: number | null = 9,
) => ({
	seat: name,
	week,
	session,
	weekFull: week !== null && week >= FULL,
	sessionFull: session !== null && session >= FULL,
	sessionResets: null,
	weekResets: null,
	readAt: NOW,
	weekRead: { percent: null, atMs: null },
	fits,
});

const buildFinished = (number: number, over: Record<string, unknown> = {}) => ({
	root: "wfc",
	issues: [number],
	launchedAt: NOW - 3 * HOUR,
	finishedAt: NOW - HOUR + number,
	acts: {},
	...over,
});

const tickOrStop = (over: Record<string, unknown>) =>
	decideTick({
		now: NOW,
		mode: "away",
		runFrom: NOW - 4 * HOUR,
		stopRequested: false,
		frontier: [buildRow("wfc", 1), buildRow("wfc", 2), buildRow("wfc", 3)],
		retroBundles: [],
		running: [],
		freeSlots: 2,
		seats: [buildSeat("~/.claude3", 40, 20), buildSeat("~/.claude2", 10, 10)],
		history: [],
		lastActAt: {},
		...over,
	});

const tick = (over: Record<string, unknown>) => ticked(tickOrStop(over));

const launched = (d: ReturnType<typeof tick>) =>
	d.launches.map((l) => `${l.root}#${l.issues.join("+")}`);

describe("a repo hold (#3860)", () => {
	const frontier = [buildRow("wfc", 1), buildRow("other", 2)];
	const withheld = {
		root: "wfc",
		number: 1,
		why: "a probe hold stops launches into its checkout",
	};

	it("withholds a probe-held checkout's launches and no other's", () => {
		const d = tick({ frontier, holds: [{ root: "wfc", kind: "probe" }] });

		expect(launched(d)).toEqual(["other#2"]);
		expect(d).toMatchObject({ skipped: [withheld] });
	});

	it("withholds a probe-held checkout's gate judgements too", () => {
		const d = tick({
			frontier: [],
			judgements: [{ root: "wfc", number: 1, prompt: "/judge 1" }],
			holds: [{ root: "wfc", kind: "probe" }],
		});

		expect(launched(d)).toEqual([]);
		expect(d).toMatchObject({ skipped: [withheld] });
	});

	it("keeps a probe-held checkout's held session back, its slot free for the other", () => {
		const d = tick({
			frontier,
			freeSlots: 1,
			resumable: [{ jobId: "j", root: "wfc", at: NOW - HOUR, line: "j" }],
			holds: [{ root: "wfc", kind: "probe" }],
		});

		expect(d).toMatchObject({ resumes: [] });
		expect(launched(d)).toEqual(["other#2"]);
	});

	it("idles on the probe hold, naming its checkout, issue and age, where it alone skipped every row (#4736)", () => {
		const d = tick({
			frontier: [buildRow("/r/wfc", 1)],
			holds: [
				{ root: "/r/wfc", kind: "probe", issue: null, raisedAt: null },
				{
					root: "/r/wfc",
					kind: "probe",
					issue: 4716,
					raisedAt: NOW - 6 * HOUR,
				},
			],
		});

		expect(d.idle).toEqual(
			buildIdle("a probe hold stops every launch", ": wfc #4716, held 6h 0m"),
		);
	});

	it("names a probe not yet stored as raised this tick, its issue unfiled", () => {
		const d = tick({
			frontier: [buildRow("/r/wfc", 1)],
			holds: [{ root: "/r/wfc", kind: "probe", issue: null, raisedAt: null }],
		});

		expect(d.idle).toEqual(
			buildIdle(
				"a probe hold stops every launch",
				": wfc no issue filed yet, raised this tick",
			),
		);
	});

	it("idles on the probe hold, as where it alone skipped every row, where the other skipped row was already running (#7112)", () => {
		const d = tick({
			frontier,
			running: [{ root: "other", issues: [2] }],
			holds: [{ root: "wfc", kind: "probe", issue: 9, raisedAt: NOW }],
		});

		expect(d.idle).toEqual(
			buildIdle("a probe hold stops every launch", ": wfc #9, held 0m"),
		);
	});

	it("withholds nothing for a park hold", () => {
		const d = tick({ frontier, holds: [{ root: "wfc", kind: "park" }] });

		expect(launched(d)).toEqual(["wfc#1", "other#2"]);
	});
});

describe("decideTick's stops and pauses (#2007, #3859)", () => {
	it("stops on an explicit stop", () => {
		expect(tickOrStop({ stopRequested: true })).toMatchObject({
			stop: "explicit",
		});
	});

	it("stops on a damaged control ahead of the explicit stop it reads as (#3389)", () => {
		expect(
			tickOrStop({
				stopRequested: true,
				controlDamaged: "/c is damaged (bad)",
			}),
		).toEqual({ stop: "control-damaged", detail: "/c is damaged (bad)" });
	});

	describe("a paused loop (#3856)", () => {
		const paused = { by: "founder", at: NOW - HOUR };
		const idle = {
			launches: [],
			skipped: [],
			idle: buildIdle(
				"paused by",
				` founder at ${new Date(NOW - HOUR).toISOString()}`,
			),
			held: [],
			resumes: [],
		};

		it("idles, launching nothing, ranked tickets and gate judgements alike", () => {
			expect(
				tick({
					paused,
					judgements: [{ root: "wfc", number: 4, prompt: "/judge 4" }],
					resumable: [{ jobId: "j", at: NOW - HOUR, line: "j" }],
				}),
			).toEqual(idle);
		});

		it("yields to an explicit stop and to a damaged control", () => {
			expect(tickOrStop({ paused, stopRequested: true })).toMatchObject({
				stop: "explicit",
			});
			expect(
				tickOrStop({ paused, controlDamaged: "/c is damaged" }),
			).toMatchObject({
				stop: "control-damaged",
			});
		});

		it("comes ahead of the allowance wait", () => {
			expect(
				tick({ paused, seats: [buildSeat("~/.claude3", FULL, 20)] }),
			).toEqual(idle);
		});
	});

	it("gives a loop started any length of time ago no stop for its age", () => {
		expect(tick({ runFrom: 0 })).not.toHaveProperty("stop");
	});

	it("launches into a checkout whose last three launches finished with no act (#5767)", () => {
		const d = tick({
			history: [buildFinished(7), buildFinished(8), buildFinished(9)],
		});
		expect(launched(d)).toEqual(["wfc#1", "wfc#2"]);
	});

	it("waits on the earliest weekly reset once every seat is weekly-full (#3859)", () => {
		const earliest = NOW + 1000;
		const d = tick({
			seats: [
				{ ...buildSeat("a", 100, 10), weekResets: NOW + 5000 },
				{
					...buildSeat("b", null, null, null),
					weekFull: true,
					weekResets: earliest,
				},
				{ ...buildSeat("c", 100, 10), weekResets: null },
			],
		});
		expect(d).not.toHaveProperty("stop");
		expect(d).toMatchObject({
			launches: [],
			planWait: { resets: earliest },
			idle: buildIdle(
				"a plan resets",
				` at ${new Date(earliest).toISOString()}`,
			),
		});
		expect(buildLoopWait(d.idle)).toBe(
			`a plan resets at ${new Date(earliest).toISOString()}`,
		);
	});

	it("waits on the allowance with the reset unread where no seat's will parse", () => {
		expect(tick({ seats: [buildSeat("a", 100, 10)] })).toMatchObject({
			planWait: { resets: null },
			idle: buildIdle("a plan resets", ", its time unread"),
		});
	});

	it("waits on the allowance ahead of a full house of slots, launching nothing", () => {
		expect(
			tick({ seats: [buildSeat("a", 100, 10)], freeSlots: 0 }),
		).toHaveProperty("planWait.resets", null);
	});

	it("launches on the first tick a bar has reset", () => {
		expect(
			tick({ seats: [buildSeat("a", 10, 10)], frontier: [buildRow("/r", 1)] })
				.launches,
		).toHaveLength(1);
	});

	it("waits through a 5-hour cap, naming the seat and its reset, and never stops (#2606)", () => {
		const d = tick({
			seats: [
				buildSeat("a", 100, 10),
				{
					...buildSeat("b", 50, 100, null),
					sessionResets: "2026-10-18T14:00:00Z",
				},
			],
		});
		expect(d).not.toHaveProperty("stop");
		expect(d).toMatchObject({
			launches: [],
			idle: buildIdle(
				"the 5-hour bar is full on",
				" b until its 5-hour reset 2026-10-18T14:00:00Z",
			),
		});
	});

	it("names a 5-hour wait beside the seat with room that holds the tick", () => {
		const five = { ...buildSeat("a", 40, 100, null), sessionResets: "3pm" };
		expect(tick({ seats: [five, buildSeat("b", 98, 5, 0)] })).toMatchObject({
			idle: buildIdle(
				"no plan has room right now",
				"; the 5-hour bar is full on a until its 5-hour reset 3pm",
			),
		});
		expect(tick({ seats: [five, buildSeat("b", 98, 5, null)] })).toMatchObject({
			idle: buildIdle(
				"no plan has room right now",
				"; the 5-hour bar is full on a until its 5-hour reset 3pm",
			),
		});
	});

	it("names every seat waiting on its 5-hour bar, an unread reset as unread", () => {
		const d = tick({
			seats: [
				{ ...buildSeat("a", 40, 100, null), sessionResets: "3pm" },
				buildSeat("b", 50, 100),
			],
		});
		expect(d).toMatchObject({
			idle: buildIdle(
				"the 5-hour bar is full on",
				" a until its 5-hour reset 3pm, b until its 5-hour reset (unread)",
			),
		});
	});

	it("waits without stopping when a seat with room has no fresh reading", () => {
		const d = tick({
			seats: [buildSeat("a", 100, 10), buildSeat("b", null, 5)],
		});
		expect(d).not.toHaveProperty("stop");
		expect(d).toMatchObject({
			launches: [],
			idle: buildIdle("no plan has room right now"),
		});
	});

	it("waits without stopping when a seat with room has no sized cap", () => {
		const d = tick({
			seats: [buildSeat("a", 100, 10), buildSeat("b", 98, 5, null)],
		});
		expect(d).not.toHaveProperty("stop");
		expect(d).toMatchObject({
			launches: [],
			idle: buildIdle("no plan has room right now"),
		});
	});
});

describe("decideTick on overflow seats (#2611)", () => {
	const full = (name: string) => buildSeat(name, 100, 10, null);
	const buildOverflow = (
		name: string,
		fits: number | null,
		spentUntil: string | null = null,
	) => ({
		seat: name,
		fits,
		spentUntil,
		why: fits === null ? "the session cost table is unreadable" : null,
	});
	const seats = (d: { launches?: { seat: string }[] }) =>
		(d.launches ?? []).map((l) => l.seat);

	it("launches on an overflow seat only once every plan seat is weekly-full", () => {
		const d = tick({
			seats: [full("a"), full("b")],
			overflow: [buildOverflow("x", 5)],
		});
		expect(seats(d)).toEqual(["x", "x"]);
		expect(launched(d)).toEqual(["wfc#1", "wfc#2"]);
	});

	it("never overflows while a plan seat is not weekly-full, naming it", () => {
		const five = { ...buildSeat("b", 50, 100, null), sessionResets: "3pm" };
		const d = tick({
			seats: [full("a"), five],
			overflow: [buildOverflow("x", 5)],
		});
		expect(d).not.toHaveProperty("stop");
		expect(d).toMatchObject({
			launches: [],
			idle: buildIdle(
				"the 5-hour bar is full on",
				" b until its 5-hour reset 3pm; no overflow launch: b not weekly-full",
			),
		});
		expect(
			seats(
				tick({
					seats: [full("a"), buildSeat("b", 10, 10)],
					overflow: [buildOverflow("x", 5)],
				}),
			),
		).toEqual(["b", "b"]);
	});

	it("launches nothing on a logged-out seat, naming it, and keeps overflow shut (#5940)", () => {
		const out = {
			...buildSeat("b", 10, 10),
			loggedOut: true as const,
			fits: 0,
		};
		const d = tick({
			seats: [full("a"), out],
			overflow: [buildOverflow("x", 5)],
		});
		expect(d).toMatchObject({
			launches: [],
			idle: buildIdle(
				"no plan has room right now",
				"; logged out: b; no overflow launch: b (logged out) not weekly-full",
			),
		});
	});

	it("overflows past a logged-out seat whose last reading is still weekly-full (#5940)", () => {
		const out = { ...full("b"), loggedOut: true as const, fits: 0 };
		expect(
			seats(
				tick({ seats: [full("a"), out], overflow: [buildOverflow("x", 5)] }),
			),
		).toEqual(["x", "x"]);
	});

	it("takes the first overflow seat in failover order whose budget fits a launch", () => {
		const d = tick({
			seats: [full("a")],
			overflow: [
				buildOverflow("x", 0, "2026-11-20"),
				buildOverflow("y", 3),
				buildOverflow("z", 9),
			],
		});
		expect(seats(d)).toEqual(["y", "y"]);
	});

	it("launches no more than the budget fits", () => {
		const d = tick({
			freeSlots: 3,
			seats: [full("a")],
			overflow: [buildOverflow("x", 1)],
		});
		expect(launched(d)).toEqual(["wfc#1"]);
	});

	it("waits, never stopping, on a budget held by running sessions or unread", () => {
		const d = tick({
			seats: [full("a")],
			overflow: [
				buildOverflow("x", 0),
				buildOverflow("y", null),
				buildOverflow("z", 0, "2026-10-28"),
			],
		});
		expect(d).not.toHaveProperty("stop");
		expect(d).toMatchObject({
			launches: [],
			idle: buildIdle(
				"a plan resets",
				", its time unread; every plan seat is weekly-full; overflow x budget held by running sessions, y budget unread (the session cost table is unreadable), z exhausted until 2026-10-28",
			),
		});
	});

	it("waits on the allowance once every plan seat is weekly-full and every key is spent", () => {
		expect(
			tick({
				seats: [full("a"), full("b")],
				overflow: [
					buildOverflow("x", 0, "2026-11-20"),
					buildOverflow("y", 0, "2026-10-28"),
				],
			}),
		).toMatchObject({
			launches: [],
			planWait: { resets: null },
			idle: { reason: "a plan resets", detail: expect.any(String) },
		});
	});

	it("decides as before with no overflow seat declared", () => {
		for (const plan of [[full("a")], [full("a"), buildSeat("b", 10, 10)]])
			expect(tick({ seats: plan, overflow: [] })).toEqual(
				tick({ seats: plan }),
			);
	});
});

describe("pickMoveSeat (#3735)", () => {
	const Blocked = NOW - 10 * 60 * 1000;
	const buildOwn = (
		week: number | null,
		session: number | null,
		over: Partial<SizedSeat> = {},
	) => ({
		...buildSeat("own", week, session),
		readAt: NOW,
		...over,
	});
	const pick = (
		seats: SizedSeat[],
		launchSeat: string | null = null,
		overflow: Partial<Parameters<typeof pickMoveSeat>[0]> = {},
	) =>
		pickMoveSeat({
			seats,
			launchSeat,
			ownSeat: "own",
			since: Blocked,
			billingStops: [],
			now: NOW,
			...overflow,
		});
	const api = { seat: "api", fits: 2, spentUntil: null, why: null };

	it("never returns the blocked seat while its limit holds", () => {
		expect(pick([buildOwn(50, FULL, { fits: null })]).seat).toBeNull();
		expect(pick([buildOwn(FULL, 10, { fits: null })]).seat).toBeNull();
		expect(pick([buildOwn(95, 95, { fits: 0 })]).seat).toBeNull();
		expect(pick([buildOwn(null, null, { fits: null })]).seat).toBeNull();
	});

	it("follows the launch order: the chosen plan, then soonest weekly reset (#3734)", () => {
		const blocked = buildOwn(FULL, 10, { fits: null });
		const later = {
			...buildSeat("later", 10, 10),
			weekResets: NOW + 2 * HOUR,
			fits: 1,
		};
		const sooner = {
			...buildSeat("sooner", 10, 10),
			weekResets: NOW + HOUR,
			fits: 1,
		};
		const seats = [blocked, later, sooner];
		expect(pick(seats)).toMatchObject({
			seat: "sooner",
			reason: "soonest reset",
		});
		expect(pick(seats, "later")).toMatchObject({
			seat: "later",
			reason: "chosen plan",
		});
	});

	it("passes over a seat a limit moved it off until a reading since that block (#3734)", () => {
		const left = [{ seat: "gone", since: Blocked }];
		const blocked = buildOwn(FULL, 10, { fits: null });
		const buildGone = (readAt: number) => ({
			...buildSeat("gone", 10, 10),
			readAt,
			fits: 1,
		});
		expect(
			pick([blocked, buildGone(Blocked - 1)], null, { left }).seat,
		).toBeNull();
		expect(pick([blocked, buildGone(NOW)], null, { left }).seat).toBe("gone");
	});

	it("passes over a reading older than the block, however low it reads", () => {
		expect(pick([buildOwn(50, 50, { readAt: Blocked })]).seat).toBeNull();
		expect(pick([buildOwn(50, 50, { readAt: Blocked - 1 })]).seat).toBeNull();
	});

	it("returns it once a reading since the block shows it under the cut", () => {
		expect(pick([buildOwn(50, 50)]).seat).toBe("own");
	});

	it("walks a launch's order: the chosen plan, then the soonest reset", () => {
		const other = buildSeat("other", 10, 10);
		expect(pick([buildOwn(50, 50), other], "other").seat).toBe("other");
		expect(pick([buildOwn(50, 50), other], "own").seat).toBe("own");
		expect(
			pick([
				{ ...buildOwn(50, 50), weekResets: NOW + 2 * HOUR },
				{ ...other, weekResets: NOW + HOUR },
			]).seat,
		).toBe("other");
	});

	it("takes overflow only once every plan seat is weekly-full", () => {
		const overflow = { overflow: [api] };
		const fiveHourOwn = buildOwn(50, FULL, { fits: null });
		const weeklyOther = buildSeat("other", FULL, 10, null);
		expect(pick([fiveHourOwn, weeklyOther], null, overflow).seat).toBeNull();
		const weeklyOwn = buildOwn(FULL, 10, { fits: null });
		expect(pick([weeklyOwn, weeklyOther], null, overflow).seat).toBe("api");
	});

	it("holds a weekly block while another plan seat is full on its 5-hour bar alone, or the key fits none (#3736)", () => {
		const weeklyOwn = buildOwn(FULL, 10, { fits: null });
		const fiveHourOther = buildSeat("other", 50, FULL, null);
		expect(
			pick([weeklyOwn, fiveHourOther], null, { overflow: [api] }).seat,
		).toBeNull();
		const weeklyOther = buildSeat("other", FULL, 10, null);
		expect(
			pick([weeklyOwn, weeklyOther], null, {
				overflow: [{ ...api, fits: 0 }],
			}).seat,
		).toBeNull();
	});

	it("returns the key of the overflow seat it picks, on a dir a plan seat shares (#3736)", () => {
		const weeklyOwn = buildOwn(FULL, 10, { fits: null });
		const onOwnDir = { ...api, seat: "own", keyVar: "K" };
		expect(pick([weeklyOwn], null, { overflow: [onOwnDir] })).toMatchObject({
			seat: "own",
			keyVar: "K",
			reason: "overflow",
		});
	});
});

describe("decideTick with a limit-held launch (#3735)", () => {
	const spent = {
		seats: [buildSeat("a", FULL, 10, null)],
		frontier: [buildRow("/r", 1)],
	};

	it("keeps a run on spent seats alive, so the loop can resume it", () => {
		expect(tick(spent)).toHaveProperty("planWait.resets", null);
		expect(tick({ ...spent, limitHeldLines: [] })).toHaveProperty(
			"planWait.resets",
			null,
		);
		const held = tick({ ...spent, limitHeldLines: ["job42 on ~/.claude2"] });
		expect(held).not.toHaveProperty("stop");
		expect(held).toMatchObject({
			launches: [],
			planWait: { resets: null },
			idle: buildIdle(
				"a plan resets",
				", its time unread; every seat is spent; a limit-held session waits on one",
			),
		});
	});

	it("leaves every other stop standing", () => {
		expect(
			tickOrStop({ ...spent, limitHeldLines: ["job42"], stopRequested: true }),
		).toHaveProperty("stop", "explicit");
	});

	it("names each session a stop leaves held (#3785)", () => {
		expect(
			tickOrStop({
				...spent,
				limitHeldLines: ["job42 on ~/.claude2", "job43 on ~/.claude3"],
				stopRequested: true,
			}),
		).toMatchObject({
			stop: "explicit",
			detail: expect.stringMatching(
				/stop was requested; .*next start: job42 on ~\/\.claude2; job43 on ~\/\.claude3$/,
			),
		});
	});
});

describe("decideTick seats", () => {
	it("launches on the first seat with both bars under 100%, in failover order", () => {
		const d = tick({
			seats: [
				buildSeat("a", 100, 10),
				buildSeat("b", 10, 100),
				buildSeat("c", 99, 89),
			],
		});
		expect(d.launches.map((l: { seat: string }) => l.seat)).toEqual(["c", "c"]);
	});

	it("holds a seat at 98% of the week pickable (#2278)", () => {
		const d = tick({ seats: [buildSeat("a", 98, 10)] });
		expect(d).not.toHaveProperty("stop");
		expect(d.launches.map((l: { seat: string }) => l.seat)).toEqual(["a", "a"]);
	});

	it("falls through a seat the cap sized 0 to the next with room (#2432)", () => {
		const d = tick({
			seats: [buildSeat("a", 98, 10, 0), buildSeat("b", 10, 10)],
		});
		expect(d.launches.map((l: { seat: string }) => l.seat)).toEqual(["b", "b"]);
	});

	it("launches no more than the cap would on the seat (#2278)", () => {
		const d = tick({ freeSlots: 3, seats: [buildSeat("a", 98, 10, 1)] });
		expect(launched(d)).toEqual(["wfc#1"]);
	});
});

describe("decideTick past a seat's billing stop (#5479)", () => {
	const Min = 60 * 1000;
	const seats = [
		buildSeat("~/.claude2", 10, 10),
		buildSeat("~/.claude3", 40, 20),
	];
	const stopped = (minutes: number) => [
		{ seat: "~/.claude2", since: NOW - minutes * Min },
	];
	const seatsOf = (d: { launches?: { seat: string }[] }) => [
		...new Set((d.launches ?? []).map((l) => l.seat)),
	];
	const buildParkedResume = (seat: string) => ({
		jobId: "held",
		seat,
		at: NOW - Min,
		line: "held",
		parked: true,
	});

	it("passes the seat over for a new launch while the stop is under 30 min old", () => {
		expect(seatsOf(tick({ seats, launchSeat: "~/.claude2" }))).toEqual([
			"~/.claude2",
		]);
		expect(
			seatsOf(
				tick({ seats, launchSeat: "~/.claude2", billingStops: stopped(10) }),
			),
		).toEqual(["~/.claude3"]);
		expect(
			seatsOf(
				tick({ seats, launchSeat: "~/.claude2", billingStops: stopped(31) }),
			),
		).toEqual(["~/.claude2"]);
	});

	it("passes the seat over for a limit move (#8738)", () => {
		const move = (billingStops: ReturnType<typeof stopped>) =>
			pickMoveSeat({
				seats,
				launchSeat: "~/.claude2",
				ownSeat: "own",
				since: NOW - Min,
				billingStops,
				now: NOW,
			}).seat;
		expect(move([])).toBe("~/.claude2");
		expect(move(stopped(10))).toBe("~/.claude3");
		expect(move(stopped(31))).toBe("~/.claude2");
		expect(
			pickMoveSeat({
				seats,
				launchSeat: "~/.claude2",
				ownSeat: "~/.claude2",
				since: NOW - Min,
				billingStops: stopped(10),
				now: NOW,
			}).seat,
		).toBe("~/.claude2");
	});

	it("keeps a held parked session on its own plan rather than a barred one (#8738)", () => {
		const resumesOn = (billingStops: ReturnType<typeof stopped>) =>
			tick({
				freeSlots: 1,
				seats,
				typedSeat: "~/.claude2",
				billingStops,
				resumable: [buildParkedResume("~/.claude3")],
			}).resumes.map((r: { to?: string }) => r.to);
		expect(resumesOn([])).toEqual(["~/.claude2"]);
		expect(resumesOn(stopped(10))).toEqual([undefined]);
	});

	it("keeps a parked row's session on its own plan rather than a barred one (#8738)", () => {
		const routeUnder = (billingStops: ReturnType<typeof stopped>) =>
			tick({
				mode: "normal",
				freeSlots: 1,
				seats,
				typedSeat: "~/.claude2",
				billingStops,
				frontier: [
					buildRow("wfc", 2, "implement", {
						labels: ["takes:implement", "parked"],
						parkedAt: "2026-10-18T09:00:00Z",
					}),
				],
				parkers: [
					{
						root: "wfc",
						number: 2,
						job: { seat: "~/.claude3", jobId: "j2" },
						sessionId: "s-2",
						resumeCwd: "wfc",
					},
				],
			}).launches?.[0]?.parkedRoute;
		expect(routeUnder([])).toMatchObject({ resume: { seat: "~/.claude2" } });
		expect(routeUnder(stopped(10))).toMatchObject({
			resume: { seat: "~/.claude3" },
		});
	});

	it("still resumes a parked session on its own barred plan (#8738)", () => {
		const d = tick({
			freeSlots: 1,
			seats: [buildSeat("~/.claude2", 10, 10)],
			billingStops: stopped(10),
			resumable: [buildParkedResume("~/.claude2")],
		});
		expect(d.resumes.map((r: { jobId: string }) => r.jobId)).toEqual(["held"]);
	});

	it("holds a parked resume off its own full plan when only a barred one is open (#8738)", () => {
		const d = tick({
			freeSlots: 1,
			seats: [
				buildSeat("~/.claude2", 10, 10),
				buildSeat("~/.claude3", 40, 100),
			],
			billingStops: stopped(10),
			resumable: [buildParkedResume("~/.claude3")],
		});
		expect(d.resumes).toEqual([]);
	});

	it("still resumes a held session on that seat", () => {
		const d = tick({
			freeSlots: 1,
			seats: [buildSeat("~/.claude2", 10, 10)],
			billingStops: stopped(10),
			resumable: [
				{ jobId: "held", seat: "~/.claude2", at: NOW - Min, line: "held" },
			],
		});
		expect(d.resumes.map((r: { jobId: string }) => r.jobId)).toEqual(["held"]);
	});
});

describe("decideTick's seat order and reason (#3732)", () => {
	const Day = 24 * HOUR;
	const buildSeatResettingIn = (
		name: string,
		days: number | null,
		over: Record<string, unknown> = {},
	) => ({
		...buildSeat(name, 40, 20),
		weekResets: days === null ? null : NOW + days * Day,
		...over,
	});
	const picked = (d: { launches?: { seat: string; reason: string }[] }) => [
		...new Set((d.launches ?? []).map((l) => `${l.seat} ${l.reason}`)),
	];

	it("launches first on the chosen plan, wherever the founder types", () => {
		const d = tick({
			seats: [buildSeatResettingIn("a", 3), buildSeatResettingIn("b", 1)],
			launchSeat: "a",
			typedSeat: "b",
		});
		expect(picked(d)).toEqual(["a chosen plan"]);
	});

	it("takes the soonest weekly reset next, once the chosen plan is past the cut", () => {
		const d = tick({
			seats: [
				buildSeatResettingIn("a", 1, { fits: 0 }),
				buildSeatResettingIn("b", 3),
				buildSeatResettingIn("c", 2),
			],
			launchSeat: "a",
		});
		expect(picked(d)).toEqual(["c soonest reset"]);
	});

	it("falls back to the soonest reset with no plan chosen, or one not listed", () => {
		const seats = [
			buildSeatResettingIn("a", 3),
			buildSeatResettingIn("b", 2),
			buildSeatResettingIn("c", 5),
		];
		expect(picked(tick({ seats }))).toEqual(["b soonest reset"]);
		expect(picked(tick({ seats, launchSeat: null }))).toEqual([
			"b soonest reset",
		]);
		expect(picked(tick({ seats, launchSeat: "z" }))).toEqual([
			"b soonest reset",
		]);
	});

	it("sorts an unread reset after every read one, ties in seat-file order", () => {
		expect(
			picked(
				tick({
					seats: [
						buildSeatResettingIn("a", null),
						buildSeatResettingIn("b", 4),
						buildSeatResettingIn("c", 4),
					],
				}),
			),
		).toEqual(["b soonest reset"]);
		expect(
			picked(
				tick({
					seats: [
						buildSeatResettingIn("a", null),
						buildSeatResettingIn("b", null),
					],
				}),
			),
		).toEqual(["a soonest reset"]);
	});

	it("waits through a 5-hour-full chosen plan only where no other seat has room", () => {
		const five = buildSeatResettingIn("a", 1, {
			session: FULL,
			sessionFull: true,
			sessionResets: "3pm",
		});
		expect(
			picked(
				tick({ seats: [five, buildSeatResettingIn("b", 3)], launchSeat: "a" }),
			),
		).toEqual(["b soonest reset"]);
		const d = tick({
			seats: [five, buildSeatResettingIn("b", 3, { fits: 0 })],
			launchSeat: "a",
		});
		expect(d).toMatchObject({ launches: [] });
		expect(d.idle && buildIdleText(d.idle)).toContain(
			"the 5-hour bar is full on a",
		);
	});

	it("overflows only once every plan seat is weekly-full, with its reason", () => {
		const overflow = [{ seat: "x", fits: 5, spentUntil: null, why: null }];
		const weekFull = (name: string) =>
			buildSeatResettingIn(name, 1, { week: FULL, weekFull: true, fits: null });
		expect(
			picked(
				tick({
					seats: [weekFull("a"), weekFull("b")],
					launchSeat: "a",
					overflow,
				}),
			),
		).toEqual(["x overflow"]);
		const five = buildSeatResettingIn("a", 1, {
			session: FULL,
			sessionFull: true,
			fits: null,
		});
		expect(
			picked(tick({ seats: [five, weekFull("b")], launchSeat: "a", overflow })),
		).toEqual([]);
	});
});

describe("buildLoopWait, the idle alarm's reason no rank launches (#3920)", () => {
	const spent = { seats: [buildSeat("a", FULL, 10, null)], frontier: [] };
	const paused = { by: "founder", at: NOW };
	const due = { jobId: "j", seat: "a", at: NOW, line: "j held" };

	it.each([
		["a pause", { paused }, true],
		[
			"spent seats on a limit-held session",
			{ ...spent, limitHeldLines: ["j"] },
			true,
		],
		["spent seats with a resume due", { ...spent, resumable: [due] }, true],
		["no free slot", { freeSlots: 0 }, false],
		["resumes taking every slot", { freeSlots: 1, resumable: [due] }, false],
		["nothing launchable", { frontier: [] }, false],
		[
			"a probe hold over every row (#4736)",
			{
				frontier: [buildRow("/r/wfc", 1)],
				holds: [{ root: "/r/wfc", kind: "probe", issue: 9, raisedAt: NOW }],
			},
			true,
		],
		[
			"a failed shortlist",
			{ frontier: [], failedShortlists: [{ root: "/r", error: "boom" }] },
			false,
		],
	])(
		"reads %s, each tick launching nothing giving its reason",
		(_case, over, named) => {
			const d = tick(over);
			expect(d.launches).toEqual([]);
			expect(d.idle).not.toBeNull();
			expect(buildLoopWait(d.idle)).toBe(
				named && d.idle ? buildIdleText(d.idle) : null,
			);
		},
	);

	it("names a reason it does not know, and none for a tick that launched", () => {
		expect(buildLoopWait(buildIdle("a stop added later"))).toBe(
			"a stop added later",
		);
		expect(buildLoopWait(null)).toBeNull();
	});
});

describe("decideTick's resumes of held sessions (#3855)", () => {
	const buildHeld = (jobId: string, at: number, onSeat = "a") => ({
		jobId,
		seat: onSeat,
		at,
		line: `${jobId} held`,
	});
	const jobs = (d: { resumes: { jobId: string }[] }) =>
		d.resumes.map((r) => r.jobId);
	const newest = buildHeld("new", NOW - HOUR);
	const middle = buildHeld("mid", NOW - 2 * HOUR);
	const oldest = buildHeld("old", NOW - 3 * HOUR);

	it("orders resumes oldest first, whatever order they were read in", () => {
		const d = tick({ freeSlots: 3, resumable: [newest, oldest, middle] });
		expect(jobs(d)).toEqual(["old", "mid", "new"]);
	});

	it("shares the free slots with launches, resumes taken first", () => {
		const d = tick({ freeSlots: 3, resumable: [newest, oldest] });
		expect(jobs(d)).toEqual(["old", "new"]);
		expect(launched(d)).toEqual(["wfc#1"]);
	});

	it("leaves overflow resumes for a later tick and launches nothing", () => {
		const d = tick({ freeSlots: 2, resumable: [newest, middle, oldest] });
		expect(jobs(d)).toEqual(["old", "mid"]);
		expect(d).toMatchObject({
			launches: [],
			idle: buildIdle("resumes take every free slot"),
		});
		expect(jobs(tick({ freeSlots: 1, resumable: [newest] }))).toEqual(["new"]);
	});

	it("resumes nothing with no slot free", () => {
		expect(tick({ freeSlots: 0, resumable: [oldest] })).toMatchObject({
			resumes: [],
			idle: buildIdle("no free slot"),
		});
	});

	it("resumes though no seat fits a launch: a resume goes back to its own seat", () => {
		const d = tick({
			freeSlots: 2,
			seats: [buildSeat("a", 10, FULL, null)],
			resumable: [oldest],
		});
		expect(jobs(d)).toEqual(["old"]);
		expect(d).toMatchObject({ launches: [] });
	});

	describe("charged to its own seat's cap (#3895)", () => {
		it("charges an overflow seat's resume none of the plan seat's cap on its dir, and is held by none (#4147)", () => {
			const onKey = { ...oldest, keyVar: "K2" };
			const spare = tick({
				freeSlots: 4,
				seats: [buildSeat("a", 10, 10, 1)],
				resumable: [onKey],
			});
			expect(jobs(spare)).toEqual(["old"]);
			expect(launched(spare)).toEqual(["wfc#1"]);
			const spent = tick({
				freeSlots: 4,
				seats: [buildSeat("a", 10, 10, 0)],
				resumable: [onKey],
			});
			expect(jobs(spent)).toEqual(["old"]);
			expect(spent).toMatchObject({ capHeld: [] });
		});

		it("charges a resume to its seat's cap, leaving launches what remains", () => {
			const d = tick({
				freeSlots: 4,
				seats: [buildSeat("a", 10, 10, 2)],
				resumable: [oldest],
			});
			expect(jobs(d)).toEqual(["old"]);
			expect(launched(d)).toEqual(["wfc#1"]);
		});

		it("launches on the next seat where a resume took the first seat's last fit", () => {
			const d = tick({
				freeSlots: 3,
				seats: [buildSeat("a", 10, 10, 1), buildSeat("b", 10, 10, 1)],
				resumable: [oldest],
			}) as { launches: { seat: string }[]; resumes: { jobId: string }[] };
			expect(jobs(d)).toEqual(["old"]);
			expect(d.launches.map((l) => l.seat)).toEqual(["b"]);
		});

		it("starts a resume only while its seat's cap has a fit, oldest first", () => {
			const d = tick({
				freeSlots: 3,
				seats: [buildSeat("a", 10, 10, 1), buildSeat("b", 10, 10, 1)],
				resumable: [newest, oldest, buildHeld("other", NOW - HOUR, "b")],
			});
			expect(jobs(d)).toEqual(["old", "other"]);
			expect(d).toMatchObject({ launches: [] });
		});

		it("names the resume its seat's cap holds, beside one another seat starts (#3911)", () => {
			const onB = buildHeld("other", NOW - HOUR, "b");
			const d = tick({
				freeSlots: 3,
				seats: [buildSeat("a", 10, 10, 0), buildSeat("b", 10, 10, 3)],
				resumable: [oldest, onB],
			});
			expect(jobs(d)).toEqual(["other"]);
			expect(d).toMatchObject({ capHeld: [oldest] });
		});

		it("names the resume whose seat an older resume took the last fit of (#3911)", () => {
			const d = tick({
				freeSlots: 3,
				seats: [buildSeat("a", 10, 10, 1)],
				resumable: [newest, oldest],
			});
			expect(jobs(d)).toEqual(["old"]);
			expect(d).toMatchObject({ capHeld: [newest] });
		});

		it("names no resume behind the last slot, its seat sized for the slots alone (#3911)", () => {
			const d = tick({
				freeSlots: 2,
				seats: [buildSeat("a", 10, 10, 2)],
				resumable: [newest, middle, oldest],
			});
			expect(jobs(d)).toEqual(["old", "mid"]);
			expect(d).toMatchObject({ capHeld: [] });
		});

		it("names no resume on a tick with no slot free (#3911)", () => {
			const d = tick({
				freeSlots: 0,
				seats: [buildSeat("a", 10, 10, 0)],
				resumable: [oldest],
			});
			expect(jobs(d)).toEqual([]);
			expect(d).not.toHaveProperty("capHeld");
		});

		it("charges nothing for a resume on a seat the tick does not read", () => {
			const d = tick({
				freeSlots: 3,
				seats: [buildSeat("a", 10, 10, 1)],
				resumable: [buildHeld("gone", NOW - HOUR, "elsewhere")],
			});
			expect(jobs(d)).toEqual(["gone"]);
			expect(launched(d)).toEqual(["wfc#1"]);
		});

		describe("beside a parked row whose session is on the same seat", () => {
			const parkedRow = buildRow("wfc", 7, "implement", {
				labels: ["takes:implement", "parked"],
				parkedAt: "2026-10-18T09:00:00Z",
			});
			const parkers = [
				{
					root: "wfc",
					number: 7,
					sessionId: "s7",
					job: { seat: "a", jobId: "j7" },
					resumeCwd: "/c",
				},
			];
			const beside = (seats: ReturnType<typeof buildSeat>[]) =>
				tick({
					mode: "normal",
					freeSlots: 3,
					frontier: [parkedRow],
					parkers,
					seats,
					resumable: [oldest],
				});

			it("starts the swap resume and leaves the parked row waiting, on one fit", () => {
				const d = beside([buildSeat("a", 10, 10, 1)]);
				expect(jobs(d)).toEqual(["old"]);
				expect(launched(d)).toEqual([]);
			});

			it("carries the parked row to another seat with a fit once the resume takes its own (#5293)", () => {
				const d = beside([
					buildSeat("a", 10, 10, 1),
					buildSeat("b", 10, 10, 1),
				]);
				expect(jobs(d)).toEqual(["old"]);
				expect(launched(d)).toEqual(["wfc#7"]);
				expect(d.launches[0].parkedRoute).toEqual({
					resume: { seat: "b", from: "a", sessionId: "s7", cwd: "/c" },
				});
			});

			it("takes both with two fits to spare between them", () => {
				const d = beside([buildSeat("a", 10, 10, 2)]);
				expect(jobs(d)).toEqual(["old"]);
				expect(launched(d)).toEqual(["wfc#7"]);
			});
		});

		it("says resumes take the slots when they take the last fit too", () => {
			const d = tick({
				freeSlots: 1,
				seats: [buildSeat("a", 10, 10, 1)],
				resumable: [oldest],
			});
			expect(jobs(d)).toEqual(["old"]);
			expect(d).toMatchObject({
				idle: buildIdle("resumes take every free slot"),
			});
		});
	});

	it("keeps a run on spent seats alive for a resume due, as only a running loop makes it", () => {
		const spent = { seats: [buildSeat("a", FULL, 10, null)] };
		expect(tick(spent)).toHaveProperty("planWait.resets", null);
		const d = tick({ ...spent, freeSlots: 2, resumable: [oldest] });
		expect(jobs(d)).toEqual(["old"]);
		expect(d).toMatchObject({
			launches: [],
			idle: buildIdle(
				"a plan resets",
				", its time unread; every seat is spent; a resume is due",
			),
		});
	});

	it("names each resume a stop leaves due", () => {
		const d = tickOrStop({ stopRequested: true, resumable: [oldest] });
		expect(d).toMatchObject({
			stop: "explicit",
			detail:
				"stop was requested; left with a resume due, acted on only by the next start: old held",
		});
		expect(d).not.toHaveProperty("resumes");
	});
});

describe("decideTick free slot", () => {
	it("launches into every free slot", () => {
		expect(launched(tick({ freeSlots: 2 }))).toEqual(["wfc#1", "wfc#2"]);
		expect(launched(tick({ freeSlots: 1 }))).toEqual(["wfc#1"]);
	});

	it("idles on no free slot where none is free", () => {
		expect(tick({ freeSlots: 0 })).toMatchObject({
			launches: [],
			idle: buildIdle("no free slot"),
		});
	});

	it("idles on the slot, not the seat, when none is free and every seat is unread (#2362)", () => {
		const unread = [
			buildSeat("a", null, null, null),
			buildSeat("b", null, null, null),
		];
		expect(tick({ freeSlots: 0, seats: unread })).toMatchObject({
			launches: [],
			idle: buildIdle("no free slot"),
		});
	});

	it("names an unsized seat over an unread one behind it, which was never probed (#2362)", () => {
		const d = tick({
			seats: [buildSeat("a", 40, 20, null), buildSeat("b", null, null, null)],
		});
		expect(d).toMatchObject({
			launches: [],
			idle: buildIdle("no plan has room right now"),
		});
	});

	it("idles on the cap where it fits no launch on any seat with room (#2362, #2432)", () => {
		const d = tick({
			seats: [
				buildSeat("a", 98, 20, 0),
				buildSeat("b", 100, 10),
				buildSeat("c", 10, 10, 0),
			],
		});
		expect(d).not.toHaveProperty("stop");
		expect(d).toMatchObject({
			launches: [],
			idle: buildIdle("no plan has room right now"),
		});
	});

	it("names a failed shortlist and its reason, not an empty frontier, where nothing launched (#2561)", () => {
		const failedShortlists = [
			{ root: "/home/u/workflow-core", error: "exited 1 FAILED: offline" },
		];
		expect(tick({ frontier: [], failedShortlists })).toMatchObject({
			launches: [],
			idle: buildIdle(
				"shortlist failed in",
				" workflow-core: exited 1 FAILED: offline",
			),
		});
		expect(
			tick({ frontier: [buildRow("wfc", 1, "human")], failedShortlists }),
		).toMatchObject({
			idle: buildIdle(
				"shortlist failed in",
				" workflow-core: exited 1 FAILED: offline",
			),
		});
		expect(tick({ frontier: [] })).toMatchObject({
			idle: buildIdle("nothing launchable"),
		});
	});

	it("launches what the read checkouts hold despite another's failed shortlist (#2561)", () => {
		const d = tick({
			failedShortlists: [{ root: "/home/u/other", error: "exited 1" }],
		});
		expect(launched(d)).toEqual(["wfc#1", "wfc#2"]);
		expect(d).toMatchObject({ idle: null });
	});

	it("idles on the unread seats where a slot is free (#2362)", () => {
		const d = tick({
			freeSlots: 2,
			seats: [
				buildSeat("a", null, null, null),
				buildSeat("b", null, null, null),
			],
		});
		expect(d).toMatchObject({
			launches: [],
			idle: buildIdle("no plan has room right now"),
		});
	});
});

describe("decideTick's unproven-launch cap (#4223)", () => {
	const Act = NOW - HOUR;
	const buildRunning = (jobId: string, launchedAt: number, over = {}) => ({
		root: "wfc",
		issues: [90],
		jobId,
		launchedAt,
		finishedAt: null,
		...over,
	});
	const sinceAct = (n: number) =>
		Array.from({ length: n }, (_, i) => buildRunning(`j${i}`, Act + 1 + i));
	const capIdle = buildIdle(
		"3 launches since the last act are running",
		` (wfc last act ${new Date(Act).toISOString()})`,
	);

	it("launches none past three running since the last act, whatever the free slots", () => {
		const d = tick({
			freeSlots: 5,
			history: sinceAct(3),
			lastActAt: { wfc: Act },
		});
		expect(d).toMatchObject({ launches: [], idle: capIdle });
	});

	it("fills only the cap's room where fewer than three run unproven", () => {
		const d = tick({
			freeSlots: 5,
			history: sinceAct(1),
			lastActAt: { wfc: Act },
		});
		expect(launched(d)).toEqual(["wfc#1", "wfc#2"]);
	});

	it("counts nothing launched before the last act, so an act frees the cap", () => {
		const proven = [0, 1, 2].map((i) => buildRunning(`p${i}`, Act - 1 - i));
		const d = tick({ freeSlots: 3, history: proven, lastActAt: { wfc: Act } });
		expect(launched(d)).toEqual(["wfc#1", "wfc#2", "wfc#3"]);
	});

	it("counts a launch resumed into a slot since the last act, and passes over finished and park-stopped ones", () => {
		const history = [
			buildRunning("r", Act - HOUR, {
				relaunchedAt: Act + 1,
				slotTakenAt: Act + 1,
			}),
			buildRunning("f", Act + 1, { finishedAt: NOW - 1 }),
			buildRunning("p", Act + 1, { parkStopped: Act + 2 }),
		];
		const d = tick({ freeSlots: 5, history, lastActAt: { wfc: Act } });
		expect(launched(d)).toEqual(["wfc#1", "wfc#2"]);
	});

	it("passes over a restart since the last act that kept its slot (#4684)", () => {
		const kept = buildRunning("k", Act - HOUR, { relaunchedAt: Act + 1 });
		const d = tick({
			freeSlots: 5,
			history: [...sinceAct(2), kept],
			lastActAt: { wfc: Act },
		});
		expect(launched(d)).toEqual(["wfc#1"]);
	});

	it("passes over a launch stopped on its seat's limit until a resume restarts it", () => {
		const stopped = buildRunning("s", Act + 1, { limitHeld: {} });
		const resumed = buildRunning("r", Act + 1, {
			limitHeld: { resumedAt: Act + 2 },
		});
		const free = (history: unknown[]) =>
			launched(tick({ freeSlots: 5, history, lastActAt: { wfc: Act } })).length;
		expect(free([...sinceAct(2), stopped])).toBe(1);
		expect(free([...sinceAct(2), resumed])).toBe(0);
	});

	it("holds every running launch unproven where no act reads", () => {
		const d = tick({
			freeSlots: 5,
			history: [0, 1, 2].map((i) => buildRunning(`j${i}`, NOW - 10 * HOUR + i)),
			lastActAt: {},
		});
		expect(d).toMatchObject({
			launches: [],
			idle: buildIdle(
				"3 launches since the last act are running",
				" (wfc no act read)",
			),
		});
	});

	it("counts a resume against the cap, and names the cap where resumes take its room", () => {
		const buildDue = (jobId: string) => ({
			jobId,
			seat: "~/.claude3",
			root: "wfc",
			at: NOW - HOUR,
			line: `${jobId} held`,
		});
		const d = tick({
			freeSlots: 5,
			history: [...sinceAct(1), buildRunning("held", Act + 9)],
			resumable: [buildDue("held"), buildDue("other")],
			lastActAt: { wfc: Act },
		});
		expect(d.resumes.map((r: { jobId: string }) => r.jobId)).toEqual([
			"held",
			"other",
		]);
		expect(d).toMatchObject({ launches: [], idle: capIdle });
	});

	it("leaves the no-free-slot idle to admission where it is the tighter", () => {
		expect(
			tick({ freeSlots: 0, history: sinceAct(3), lastActAt: { wfc: Act } }),
		).toMatchObject({ idle: buildIdle("no free slot") });
	});

	it("counts each checkout's cap from its own last act (#5275)", () => {
		const buildOther = (n: number) => ({ ...buildRow("dv", n), root: "dv" });
		const d = tick({
			freeSlots: 5,
			frontier: [buildRow("wfc", 1), buildOther(2)],
			history: sinceAct(3),
			lastActAt: { wfc: Act, dv: Act },
		});
		expect(launched(d)).toEqual(["dv#2"]);
		expect(d.skipped).toEqual([
			expect.objectContaining({
				root: "wfc",
				why: "3 launches since its checkout's last act are running",
			}),
		]);
	});

	it("names each checkout's hold where different holds skip every row (#5275)", () => {
		const d = tick({
			freeSlots: 5,
			frontier: [buildRow("wfc", 1), { ...buildRow("dv", 2), root: "dv" }],
			history: sinceAct(3),
			lastActAt: { wfc: Act },
			breakerRoom: { dv: 0 },
		});
		expect(d.idle).toEqual(
			buildIdle(
				"every launchable checkout is held",
				": wfc 3 launches since its checkout's last act are running; dv its checkout's throughput breaker is open",
			),
		);
	});

	it("is a wait the queue moves through, not one the idle alarm names", () => {
		expect(buildLoopWait(capIdle)).toBeNull();
	});
});

describe("an open throughput breaker (#5275)", () => {
	const frontier = [
		buildRow("wfc", 1),
		buildRow("wfc", 2),
		{ ...buildRow("dv", 3), root: "dv" },
	];
	const due = {
		jobId: "j",
		seat: "~/.claude3",
		root: "wfc",
		at: NOW - HOUR,
		line: "j",
	};

	it("launches and resumes nothing into its checkout, and fills the others", () => {
		const d = tick({
			frontier,
			freeSlots: 3,
			resumable: [due],
			breakerRoom: { wfc: 0 },
		});
		expect(launched(d)).toEqual(["dv#3"]);
		expect(d.resumes).toEqual([]);
		expect(d.skipped).toContainEqual(
			expect.objectContaining({
				root: "wfc",
				why: "its checkout's throughput breaker is open",
			}),
		);
	});

	it("admits one trial launch where it leaves room, and still no resume", () => {
		const d = tick({
			frontier,
			freeSlots: 3,
			resumable: [due],
			breakerRoom: { wfc: 1 },
		});
		expect(launched(d)).toEqual(["wfc#1", "dv#3"]);
		expect(d.resumes).toEqual([]);
	});

	it("names the breaker, as where it alone skips every row, where rows no loop launches skip beside it (#7112)", () => {
		const d = tick({
			frontier: [
				buildRow("wfc", 1),
				{ ...buildRow("dv", 2, "human"), root: "dv" },
				{
					...buildRow("dv", 3),
					root: "dv",
					labels: ["takes:implement", "waiting:external"],
				},
			],
			breakerRoom: { wfc: 0 },
		});
		expect(d.skipped.map((s) => s.why)).toEqual([
			"its checkout's throughput breaker is open",
			"takes:human",
			"waiting:external",
		]);
		expect(d.idle).toEqual(
			buildIdle(
				"every launchable checkout is held",
				": wfc its checkout's throughput breaker is open",
			),
		);
	});

	it("reads nothing launchable, unlike a breaker's skip, where only rows no loop launches skip (#7112)", () => {
		const d = tick({
			frontier: [{ ...buildRow("dv", 2, "human"), root: "dv" }],
			breakerRoom: { wfc: 0 },
		});
		expect(d.idle).toEqual(buildIdle("nothing launchable"));
	});

	it("passes over a row that cannot commit for its one trial launch, launching the /implement row as the trial instead (#7121)", () => {
		const d = tick({
			frontier: [buildRow("wfc", 1, "wayfinder"), buildRow("wfc", 2)],
			freeSlots: 3,
			breakerRoom: { wfc: 1 },
		});
		expect(launched(d)).toEqual(["wfc#2"]);
		expect(d.skipped).toContainEqual({
			root: "wfc",
			number: 1,
			why: "its checkout's throughput breaker is open and takes only an /implement launch as its trial",
		});
	});

	it("passes over a gate judgement for its one trial launch, launching the /implement row as the trial instead (#7121)", () => {
		const d = tick({
			frontier: [buildRow("wfc", 2)],
			judgements: [{ root: "wfc", number: 3, prompt: "/triage 3" }],
			breakerRoom: { wfc: 1 },
		});
		expect(launched(d)).toEqual(["wfc#2"]);
		expect(d.skipped).toContainEqual({
			root: "wfc",
			number: 3,
			why: "its checkout's throughput breaker is open and takes only an /implement launch as its trial",
		});
	});

	it("names the trial hold where it alone skips every row (#7121)", () => {
		const d = tick({
			frontier: [buildRow("wfc", 1, "wayfinder")],
			breakerRoom: { wfc: 1 },
		});
		expect(d.idle).toEqual(
			buildIdle(
				"every launchable checkout is held",
				": wfc its checkout's throughput breaker is open and takes only an /implement launch as its trial",
			),
		);
	});

	it("names the breaker where it alone skips every row", () => {
		const d = tick({ frontier: [buildRow("wfc", 1)], breakerRoom: { wfc: 0 } });
		expect(d.idle).toEqual(
			buildIdle(
				"every launchable checkout is held",
				": wfc its checkout's throughput breaker is open",
			),
		);
	});

	describe("landing-repair work (#7133)", () => {
		const alarm = buildRow("wfc", 2, "implement", {
			labels: ["takes:implement", "origin:lander-script", "urgent"],
		});
		const landerFix = buildRow("wfc", 3, "implement", {
			writeSet: ["scripts/lib/lander-git.js", "scripts/lib/lander-git.test.ts"],
		});
		const repairs = [buildRow("wfc", 1), alarm, landerFix];

		it("launches one repair row through the breaker, marked, and holds the next", () => {
			const d = tick({
				frontier: repairs,
				freeSlots: 3,
				breakerRoom: { wfc: 0 },
			});
			expect(launched(d)).toEqual(["wfc#2"]);
			expect(d.launches[0]).toEqual(expect.objectContaining({ repair: true }));
			expect(d.skipped.map((s) => s.number)).toEqual([1, 3]);
		});

		it("launches a row writing only the lander's code and tests where no alarm row stands", () => {
			const d = tick({
				frontier: [buildRow("wfc", 1), landerFix],
				breakerRoom: { wfc: 0 },
			});
			expect(launched(d)).toEqual(["wfc#3"]);
		});

		it("launches none while a repair launch still runs there", () => {
			const d = tick({
				frontier: repairs,
				breakerRoom: { wfc: 0 },
				history: [
					{
						root: "wfc",
						issues: [9],
						jobId: "r",
						launchedAt: NOW - HOUR,
						finishedAt: null,
						repair: true,
					},
				],
			});
			expect(launched(d)).toEqual([]);
		});

		it("takes no row whose write-set reaches past the lander, nor one under a probe hold", () => {
			const wider = buildRow("wfc", 4, "implement", {
				writeSet: ["scripts/lib/lander-git.js", "scripts/lib/refill-decide.js"],
			});
			expect(
				launched(tick({ frontier: [wider], breakerRoom: { wfc: 0 } })),
			).toEqual([]);
			const held = tick({
				frontier: [alarm],
				breakerRoom: { wfc: 0 },
				holds: [{ root: "wfc", kind: "probe", issue: null }],
			});
			expect(launched(held)).toEqual([]);
		});

		it("spends a breaker's room on its ordinary trial first, one repair beside it", () => {
			const d = tick({ frontier: repairs, breakerRoom: { wfc: 1 } });
			expect(launched(d)).toEqual(["wfc#1", "wfc#2"]);
			expect(d.launches.map((l) => l.repair)).toEqual([undefined, true]);
		});

		it("marks an alarm ranked ahead of the trial as repair, leaving the trial's room to the ordinary row", () => {
			const d = tick({
				frontier: [alarm, buildRow("wfc", 1)],
				freeSlots: 3,
				breakerRoom: { wfc: 1 },
			});
			expect(launched(d)).toEqual(["wfc#2", "wfc#1"]);
			expect(d.launches.map((l) => l.repair)).toEqual([true, undefined]);
		});
	});
});

describe("decideTick launch filter", () => {
	it("never launches human, children, waiting:external, parked or label-faulty rows", () => {
		const d = tick({
			freeSlots: 9,
			frontier: [
				buildRow("wfc", 1, "human"),
				buildRow("wfc", 2, "children"),
				buildRow("wfc", 3, "implement", {
					labels: ["takes:implement", "waiting:external"],
				}),
				buildRow("wfc", 4, "wayfinder", {
					labels: ["takes:wayfinder", "parked"],
				}),
				buildRow("wfc", 5, "implement", { takes: ["implement", "triage"] }),
				buildRow("wfc", 6, "implement", { takes: [] }),
				buildRow("wfc", 8, "triage"),
				buildRow("wfc", 9, "wayfinder", {
					labels: ["takes:wayfinder", "wayfinder:grilling"],
				}),
			],
		});
		expect(launched(d)).toEqual(["wfc#8", "wfc#9"]);
		expect(d.skipped.map((s: { number: number }) => s.number)).toEqual([
			1, 2, 3, 4, 5, 6,
		]);
	});

	it("checks first where the row's latest /implement launch committed and did not close (#3782)", () => {
		const d = tick({
			freeSlots: 1,
			frontier: [buildRow("wfc", 1)],
			history: [
				buildFinished(1, { prompt: "/implement 1", acts: { commit: 1 } }),
			],
		});
		expect(d.launches).toEqual([
			expect.objectContaining({
				issues: [1],
				prompt: verifyPrompt1,
			}),
		]);
	});

	it("hands back plain /implement once a later launch left the row open (#3782)", () => {
		const d = tick({
			freeSlots: 1,
			frontier: [buildRow("wfc", 1)],
			history: [
				buildFinished(1, { prompt: "/implement 1", acts: { commit: 1 } }),
				buildFinished(1, { prompt: verifyPrompt1, acts: {} }),
			],
		});
		expect(d.launches[0].prompt).toBe("/implement 1");
	});

	it("tells the next /implement launch to gate first where the last ended with no act (#5399)", () => {
		const d = tick({
			freeSlots: 1,
			frontier: [buildRow("wfc", 1)],
			history: [buildFinished(1, { prompt: "/implement 1", acts: {} })],
		});
		expect(d.launches[0].prompt).toMatch(
			/^\/implement 1 — .*rule-text\.sh blocked-ticket-gate/,
		);
	});

	it("launches a relabelled row on its own command, whatever its last launch did (#3782)", () => {
		const d = tick({
			freeSlots: 1,
			frontier: [buildRow("wfc", 1, "triage")],
			history: [
				buildFinished(1, { prompt: "/implement 1", acts: { commit: 1 } }),
			],
		});
		expect(d.launches[0].prompt).toBe("/triage 1");
	});

	it("launches a map at any kind, an exhausted takes:wayfinder map as /wayfinder (#2639, #3569)", () => {
		const ticks = ["to-spec", "to-tickets", "implement", "wayfinder"].map(
			(k, i) =>
				tick({
					frontier: [
						buildRow("wfc", 1 + i, k, {
							labels: [`takes:${k}`, "wayfinder:map"],
						}),
					],
				}),
		);
		expect(ticks.map((d) => d.launches[0].prompt)).toEqual([
			"/to-spec 1",
			"/to-tickets 2",
			"/implement 3",
			"/wayfinder 4",
		]);
		expect(ticks.flatMap((d) => d.skipped)).toEqual([]);
	});

	it("prompts each launchable kind with its own command", () => {
		const kinds = ["implement", "wayfinder", "to-spec", "to-tickets", "triage"];
		const launches = kinds.map(
			(k, i) => tick({ frontier: [buildRow("wfc", 10 + i, k)] }).launches[0],
		);
		expect(launches.map((l: { prompt: string }) => l.prompt)).toEqual(
			kinds.map((k, i) => `/${k} ${10 + i}`),
		);
	});

	it("skips an issue already running in that repo, not its namesake elsewhere", () => {
		const d = tick({
			frontier: [buildRow("wfc", 1), buildRow("dv", 1), buildRow("wfc", 2)],
			running: [{ root: "wfc", issues: [1] }],
		});
		expect(launched(d)).toEqual(["dv#1", "wfc#2"]);
		expect(d.skipped).toEqual([
			{ root: "wfc", number: 1, why: "already running" },
		]);
	});

	it("skips a gate judgement whose issue is already running", () => {
		const d = tick({
			frontier: [],
			judgements: [{ root: "wfc", number: 3, prompt: "/triage 3" }],
			running: [{ root: "wfc", issues: [3] }],
		});
		expect(d.launches).toEqual([]);
		expect(d.skipped).toEqual([
			{ root: "wfc", number: 3, why: "already running" },
		]);
	});

	it("launches a retro bundle once, with its printed prompt", () => {
		const d = tick({
			frontier: [
				buildRow("wfc", 4, "triage"),
				buildRow("wfc", 5, "triage"),
				buildRow("wfc", 6),
			],
			retroBundles: [
				{
					root: "wfc",
					issues: [4, 5],
					prompt: "/triage 4 5 …",
				},
			],
		});
		expect(d.launches).toEqual([
			expect.objectContaining({
				issues: [4, 5],
				prompt: "/triage 4 5 …",
			}),
			expect.objectContaining({ issues: [6], prompt: "/implement 6" }),
		]);
	});
});

describe("decideTick on parked rows (#3621)", () => {
	const parked = (number: number, parkedAt: string | null) =>
		buildRow("wfc", number, "implement", {
			labels: ["takes:implement", "parked"],
			parkedAt,
		});
	const frontier = [
		buildRow("wfc", 1),
		parked(2, "2026-10-18T09:00:00Z"),
		parked(3, "2026-10-17T09:00:00Z"),
	];

	it("launches parked rows first in normal mode, oldest park first, each carrying its route", () => {
		const d = tick({ mode: "normal", freeSlots: 9, frontier });
		expect(launched(d)).toEqual(["wfc#3", "wfc#2", "wfc#1"]);
		const unread = { afresh: "no session that parked it is recorded" };
		expect(
			d.launches.map((l: { parkedRoute?: unknown }) => l.parkedRoute),
		).toEqual([unread, unread, undefined]);
	});

	it("gives the one free slot to a parked row over a higher-ranked one (#3872)", () => {
		const d = tick({
			mode: "normal",
			freeSlots: 1,
			frontier: [buildRow("wfc", 1), parked(2, "2026-10-18T09:00:00Z")],
			seats: [buildSeat("/s1", 10, 10)],
			parkers: [
				{
					root: "wfc",
					number: 2,
					sessionId: "s-2",
					job: { seat: "/s1", jobId: "j-2" },
					resumeCwd: "wfc",
				},
			],
		});
		expect(launched(d)).toEqual(["wfc#2"]);
		expect(d.launches[0].parkedRoute).toEqual({
			resume: { seat: "/s1", sessionId: "s-2", cwd: "wfc" },
		});
	});

	it("leaves a row whose label has gone in its rank, resuming nothing though a marker still lists it (#3872)", () => {
		const d = tick({
			mode: "normal",
			freeSlots: 9,
			frontier: [buildRow("wfc", 1), buildRow("wfc", 2)],
			parkers: [
				{
					root: "wfc",
					number: 2,
					sessionId: "s-2",
					job: { seat: "/s1", jobId: "j-2", cwd: "wfc" },
					resumeCwd: "wfc",
				},
			],
		});
		expect(launched(d)).toEqual(["wfc#1", "wfc#2"]);
		expect(
			d.launches.map((l: { parkedRoute?: unknown }) => l.parkedRoute),
		).toEqual([undefined, undefined]);
	});

	it("puts an unreadable park start first, as the oldest", () => {
		const d = tick({
			mode: "normal",
			freeSlots: 9,
			frontier: [...frontier, parked(4, null)],
		});
		expect(launched(d)).toEqual(["wfc#4", "wfc#3", "wfc#2"]);
	});

	const judgement = { root: "wfc", number: 7, prompt: "/triage 7" };

	it("launches parked rows ahead of gate judgements in normal mode, judgements ahead of the rest (#3713)", () => {
		const one = tick({
			mode: "normal",
			freeSlots: 1,
			frontier: [parked(2, "2026-10-18T09:00:00Z")],
			judgements: [judgement],
		});
		expect(launched(one)).toEqual(["wfc#2"]);
		const d = tick({
			mode: "normal",
			freeSlots: 2,
			frontier: [buildRow("wfc", 1), parked(2, "2026-10-18T09:00:00Z")],
			judgements: [judgement],
		});
		expect(launched(d)).toEqual(["wfc#2", "wfc#7"]);
	});

	it("walks a parked row behind its own issue's queued judgement (#3713)", () => {
		const d = tick({
			mode: "normal",
			freeSlots: 9,
			frontier: [parked(2, "2026-10-18T09:00:00Z"), parked(7, null)],
			judgements: [judgement],
		});
		expect(launched(d)).toEqual(["wfc#2", "wfc#7"]);
		expect(d.launches[1].gate).toBe(true);
		expect(d.skipped).toEqual([
			{ root: "wfc", number: 7, why: "already running" },
		]);
	});

	it("skips parked rows in away mode, gate judgements still first (#2355, #3713)", () => {
		const d = tick({
			mode: "away",
			freeSlots: 9,
			frontier,
			judgements: [judgement],
		});
		expect(launched(d)).toEqual(["wfc#7", "wfc#1"]);
		expect(d.skipped).toEqual([
			{ root: "wfc", number: 2, why: "parked" },
			{ root: "wfc", number: 3, why: "parked" },
		]);
	});

	it("launches an untyped takes:wayfinder ticket, as the morning review is filed, parked or not", () => {
		const review = (n: number, labels: string[]) =>
			buildRow("wfc", n, "wayfinder", {
				labels: ["takes:wayfinder", ...labels],
			});
		const d = tick({
			mode: "normal",
			freeSlots: 9,
			frontier: [review(5, []), review(6, ["parked"])],
		});
		expect(d.launches.map((l: { prompt: string }) => l.prompt)).toEqual([
			"/wayfinder 6",
			"/wayfinder 5",
		]);
	});
});

describe("decideTick on a parked row's session seat (#3669)", () => {
	const parked = buildRow("wfc", 2, "implement", {
		labels: ["takes:implement", "parked"],
		parkedAt: "2026-10-18T09:00:00Z",
	});
	const job = { seat: "/s2", jobId: "j2" };
	const buildParker = (over: Record<string, unknown> = {}) => ({
		root: "wfc",
		number: 2,
		job,
		sessionId: "s-2",
		resumeCwd: "wfc",
		...over,
	});
	const on = (
		s2: ReturnType<typeof buildSeat>,
		parkers = [buildParker()],
		s1 = buildSeat("/s1", 10, 10),
	) =>
		tick({
			mode: "normal",
			freeSlots: 1,
			frontier: [parked, buildRow("wfc", 1)],
			seats: [s1, s2],
			typedSeat: "/s2",
			parkers,
		});

	it("carries the oldest parked row to the last-typed seat's one fit, the walk bounded by that seat's cap, naming no held ticket (#3872, #5293)", () => {
		const buildAt = (number: number) => ({
			...buildRow("wfc", number, "implement", {
				labels: ["takes:implement", "parked"],
				parkedAt: `2026-10-1${number}T09:00:00Z`,
			}),
		});
		const d = tick({
			mode: "normal",
			freeSlots: 3,
			frontier: [buildAt(2), buildAt(3), buildRow("wfc", 1)],
			seats: [buildSeat("/s1", 10, 10, 1), buildSeat("/s2", 40, 20, 2)],
			typedSeat: "/s1",
			parkers: [buildParker(), buildParker({ number: 3, sessionId: "s-3" })],
		});
		expect(launched(d)).toEqual(["wfc#2"]);
		expect(d.launches[0].parkedRoute).toEqual({
			resume: { seat: "/s1", from: "/s2", sessionId: "s-2", cwd: "wfc" },
		});
		expect(d.skipped).toEqual([]);
		expect(d.held).toEqual([]);
	});

	it("carries a row whose session's seat is full to the next seat with room (#5293)", () => {
		for (const full of [
			buildSeat("/s2", 100, 10),
			buildSeat("/s2", 40, 100),
			buildSeat("/s2", 40, 20, 0),
		]) {
			const d = on(full);
			expect(launched(d)).toEqual(["wfc#2"]);
			expect(d.launches[0].parkedRoute).toEqual({
				resume: { seat: "/s1", from: "/s2", sessionId: "s-2", cwd: "wfc" },
			});
		}
	});

	it("carries a row to the seat the founder last typed on, its own seat open (#5293)", () => {
		const d = tick({
			mode: "normal",
			freeSlots: 1,
			frontier: [parked],
			seats: [buildSeat("/s2", 40, 20), buildSeat("/s3", 10, 10)],
			typedSeat: "/s3",
			parkers: [buildParker()],
		});
		expect(d.launches[0].parkedRoute).toEqual({
			resume: { seat: "/s3", from: "/s2", sessionId: "s-2", cwd: "wfc" },
		});
	});

	it("falls back in seat order where the last-typed seat has no room, a launch's order (#5293)", () => {
		const route = (s1: ReturnType<typeof buildSeat>) =>
			tick({
				mode: "normal",
				freeSlots: 1,
				frontier: [parked],
				seats: [
					{ ...buildSeat("/s2", 40, 20), weekResets: NOW + 3 * HOUR },
					{ ...s1, weekResets: NOW + HOUR },
					buildSeat("/s3", 100, 10),
				],
				typedSeat: "/s3",
				parkers: [buildParker()],
			}).launches[0].parkedRoute;
		expect(route(buildSeat("/s1", 10, 10))).toEqual({
			resume: { seat: "/s1", from: "/s2", sessionId: "s-2", cwd: "wfc" },
		});
		expect(route(buildSeat("/s1", 10, 10, 0))).toEqual({
			resume: { seat: "/s2", sessionId: "s-2", cwd: "wfc" },
		});
	});

	it("holds a row whose session's seat is full where no other seat has a fit, and resumes it once its seat has room", () => {
		for (const full of [
			buildSeat("/s2", 100, 10),
			buildSeat("/s2", 40, 100),
			buildSeat("/s2", 40, 20, 0),
		]) {
			const d = on(full, [buildParker()], buildSeat("/s1", 10, 10, null));
			expect(launched(d)).toEqual([]);
			expect(d.held).toEqual([
				{
					root: "wfc",
					number: 2,
					why: "parked: its session's seat /s2 is full",
				},
			]);
		}
		const d = on(buildSeat("/s2", 40, 20, null));
		expect(launched(d)).toEqual(["wfc#2"]);
		expect(d.launches[0].parkedRoute).toEqual({
			resume: { seat: "/s2", sessionId: "s-2", cwd: "wfc" },
		});
	});

	it("names a held row for the idle alarm though the walk never reaches it (#3680)", () => {
		const full = buildSeat("/s2", 100, 10);
		const d = tick({
			mode: "normal",
			freeSlots: 1,
			frontier: [parked, buildRow("wfc", 1)],
			seats: [buildSeat("/s1", 10, 10, null), full],
			parkers: [buildParker()],
		});
		expect(launched(d)).toEqual([]);
		expect(d.skipped).toEqual([]);
		expect(d.held).toEqual([
			{ root: "wfc", number: 2, why: "parked: its session's seat /s2 is full" },
		]);
		expect(on(buildSeat("/s2", 40, 20, null)).held).toEqual([]);
	});

	it("names a held row for the idle alarm on a tick with no slot free (#3919)", () => {
		const d = tick({
			mode: "normal",
			freeSlots: 0,
			frontier: [parked],
			seats: [buildSeat("/s1", 10, 10, null), buildSeat("/s2", 100, 10)],
			parkers: [buildParker()],
		});
		expect(d).toMatchObject({ idle: buildIdle("no free slot"), launches: [] });
		expect(d.held).toEqual([
			{ root: "wfc", number: 2, why: "parked: its session's seat /s2 is full" },
		]);
	});

	describe("in away mode (#3850)", () => {
		const away = (
			s2: ReturnType<typeof buildSeat>,
			s1 = buildSeat("/s1", 10, 10),
		) =>
			tick({
				mode: "away",
				freeSlots: 1,
				frontier: [parked],
				seats: [s1, s2],
				parkers: [buildParker()],
			});

		it("names a row on a full seat with no seat to carry it to for the idle alarm, launching no parked row (#2355)", () => {
			const d = away(buildSeat("/s2", 100, 10), buildSeat("/s1", 10, 10, null));
			expect(d.held).toEqual([
				{
					root: "wfc",
					number: 2,
					why: "parked: its session's seat /s2 is full",
				},
			]);
			expect(launched(d)).toEqual([]);
		});

		it("names none where another seat has room to carry it to (#5293)", () => {
			const d = away(buildSeat("/s2", 100, 10));
			expect(d.held).toEqual([]);
			expect(d.skipped).toEqual([{ root: "wfc", number: 2, why: "parked" }]);
		});

		it("names none once the seat has room: a parked question stays excluded", () => {
			const d = away(buildSeat("/s2", 40, 20, null));
			expect(d.held).toEqual([]);
			expect(d.skipped).toEqual([{ root: "wfc", number: 2, why: "parked" }]);
		});
	});

	describe("a ticket parked at a limit cap (#3804)", () => {
		const room = buildSeat("/s2", 40, 20, null);

		it("holds it at the cap in a row, its slot going to the next row, and leaves its reporting to the idle alarm's read of its marker (#3840)", () => {
			const d = on(room, [buildParker({ limitParks: LIMIT_PARK_CAP })]);
			expect(launched(d)).toEqual(["wfc#1"]);
			const why = `parked: ${buildLimitCapText(LIMIT_PARK_CAP)}`;
			expect(d.skipped).toEqual([{ root: "wfc", number: 2, why }]);
			expect(d.held).toEqual([]);
		});

		it("holds it however its session would have routed", () => {
			const d = on(room, [
				buildParker({ limitParks: LIMIT_PARK_CAP, job: null }),
			]);
			expect(launched(d)).toEqual(["wfc#1"]);
		});

		it("resumes it short of the cap, the route carrying the count on", () => {
			const d = on(room, [buildParker({ limitParks: LIMIT_PARK_CAP - 1 })]);
			expect(launched(d)).toEqual(["wfc#2"]);
			expect(d.launches[0].parkedRoute).toEqual({
				resume: { seat: "/s2", sessionId: "s-2", cwd: "wfc" },
				limitParks: LIMIT_PARK_CAP - 1,
			});
		});

		it("carries the block its marker names on to the resume (#3949)", () => {
			const d = on(room, [buildParker({ parkCause: "PERMISSION" })]);
			expect(d.launches[0].parkedRoute).toEqual({
				resume: {
					seat: "/s2",
					sessionId: "s-2",
					cwd: "wfc",
					parkCause: "PERMISSION",
				},
			});
		});

		it("still resumes a ticket parked on a question, its marker counting nothing", () => {
			const d = on(room);
			expect(launched(d)).toEqual(["wfc#2"]);
			expect(d.held).toEqual([]);
		});
	});

	it("launches a row whose parked label has gone on its takes: command, though a marker still lists it (#3872)", () => {
		const unlabelled = buildRow("wfc", 2, "implement", { parkedAt: null });
		const d = tick({
			mode: "normal",
			freeSlots: 1,
			frontier: [unlabelled],
			seats: [buildSeat("/s1", 10, 10), buildSeat("/s2", 40, 20, null)],
			parkers: [buildParker()],
		});
		expect(launched(d)).toEqual(["wfc#2"]);
		expect(d.launches[0]).not.toHaveProperty("parkedRoute");
		expect(d.launches[0].prompt).toBe("/implement 2");
	});

	it("routes it afresh where no resume is possible: no parker, a marker naming no job, or a seat the loop does not read", () => {
		const full = buildSeat("/s2", 100, 10);
		const afresh = (d: ReturnType<typeof tick>) => d.launches[0].parkedRoute;
		expect(afresh(on(full, []))).toEqual({
			afresh: "no session that parked it is recorded",
		});
		expect(afresh(on(full, [buildParker({ job: null })]))).toEqual({
			afresh: "its session s-2's marker names no job",
		});
		expect(
			afresh(on(full, [buildParker({ job: { ...job, seat: "/gone" } })])),
		).toEqual({ afresh: "its session's seat /gone is not one the loop reads" });
	});

	describe("a session parked on an overflow seat sharing a plan seat's dir (#4147)", () => {
		const onKey = buildParker({ job: { ...job, keyVar: "K2" } });

		it("routes it afresh, never to the plan seat's resume", () => {
			const d = on(buildSeat("/s2", 40, 20, null), [onKey]);
			expect(d.launches[0].parkedRoute).toEqual({
				afresh: "its session ran on overflow seat key=K2",
			});
		});

		it("holds it on no reading of the plan seat, full as that seat reads", () => {
			const d = on(buildSeat("/s2", 100, 10), [onKey]);
			expect(d.held).toEqual([]);
			expect(d.launches[0].parkedRoute).toEqual({
				afresh: "its session ran on overflow seat key=K2",
			});
		});

		it("still resumes a marker naming no key on that seat, as a plan seat's", () => {
			const d = on(buildSeat("/s2", 40, 20, null), [buildParker()]);
			expect(d.launches[0].parkedRoute).toMatchObject({
				resume: { seat: "/s2" },
			});
		});
	});
});

describe("decideTick retro bundle with a running member", () => {
	it("skips the rest of the bundle, naming the running member", () => {
		const d = tick({
			frontier: [buildRow("wfc", 5, "triage"), buildRow("wfc", 6)],
			retroBundles: [{ root: "wfc", issues: [4, 5], prompt: "p" }],
			running: [{ root: "wfc", issues: [4] }],
		});
		expect(launched(d)).toEqual(["wfc#6"]);
		expect(d.skipped).toEqual([
			{ root: "wfc", number: 5, why: "its retro bundle's #4 is running" },
		]);
	});
});

describe("decideTick ranking", () => {
	it("follows the merged ranking: type level, then the repo launched least recently", () => {
		const { frontier, retroBundles } = mergeFrontiers([
			{
				root: "busy",
				lastLaunchAt: NOW - HOUR,
				retroBundles: [],
				rows: [
					buildRow("busy", 1),
					buildRow("busy", 2, "wayfinder", { asksQuestions: true }),
				],
			},
			{
				root: "quiet",
				lastLaunchAt: NOW - 9 * HOUR,
				retroBundles: [],
				rows: [buildRow("quiet", 3)],
			},
		]);
		const d = tick({ frontier, retroBundles, freeSlots: 3 });
		expect(launched(d)).toEqual(["busy#2", "quiet#3", "busy#1"]);
	});
});

describe("decideTick on a predicted write-set clash (#4355)", () => {
	const buildWrites = (...writeSet: string[]) => ({ writeSet });

	it("skips a row sharing a file with a launch this tick for the next row", () => {
		const d = tick({
			frontier: [
				buildRow("wfc", 1, "implement", buildWrites("scripts/a.js")),
				buildRow(
					"wfc",
					2,
					"implement",
					buildWrites("scripts/a.js", "scripts/b.js"),
				),
				buildRow("wfc", 3, "implement", buildWrites("scripts/c.js")),
			],
		});
		expect(launched(d)).toEqual(["wfc#1", "wfc#3"]);
		expect(d.skipped).toEqual([
			{
				root: "wfc",
				number: 2,
				why: "clashes on scripts/a.js with #1 launched this tick",
			},
		]);
	});

	it("skips a row whose file a running session holds", () => {
		const d = tick({
			frontier: [
				buildRow("wfc", 1, "implement", {
					...buildWrites("scripts/a.js"),
					heldBy: {
						paths: ["scripts/a.js"],
						session: "Implement 9",
						sessionId: "s-9",
					},
				}),
				buildRow("wfc", 2),
				buildRow("wfc", 3),
			],
		});
		expect(launched(d)).toEqual(["wfc#2", "wfc#3"]);
		expect(d.skipped).toEqual([
			{
				root: "wfc",
				number: 1,
				why: "clashes on scripts/a.js held by Implement 9",
			},
		]);
	});

	it("skips a row whose file an unlanded queue ref changes, naming the ref (#7301)", () => {
		const d = tick({
			frontier: [
				buildRow("wfc", 1, "implement", {
					...buildWrites("scripts/a.js"),
					heldBy: {
						paths: ["scripts/a.js"],
						session: "queue/implement-9-abc123 (#9)",
						sessionId: null,
					},
				}),
				buildRow("wfc", 2),
				buildRow("wfc", 3),
			],
		});
		expect(launched(d)).toEqual(["wfc#2", "wfc#3"]);
		expect(d.skipped).toEqual([
			{
				root: "wfc",
				number: 1,
				why: "clashes on scripts/a.js held by queue/implement-9-abc123 (#9)",
			},
		]);
	});

	it("resumes a parked row onto files its own parked session holds", () => {
		const d = tick({
			mode: "normal",
			freeSlots: 1,
			seats: [buildSeat("/s1", 10, 10)],
			frontier: [
				buildRow("wfc", 2, "implement", {
					labels: ["takes:implement", "parked"],
					parkedAt: "2026-10-18T09:00:00Z",
					...buildWrites("scripts/a.js"),
					heldBy: {
						paths: ["scripts/a.js"],
						session: "Implement 2",
						sessionId: "s-2",
					},
				}),
				buildRow("wfc", 1),
			],
			parkers: [
				{
					root: "wfc",
					number: 2,
					sessionId: "s-2",
					job: { seat: "/s1", jobId: "j-2" },
					resumeCwd: "wfc",
				},
			],
		});
		expect(launched(d)).toEqual(["wfc#2"]);
		expect(d.skipped).toEqual([]);
	});

	it("never skips on a shared stamp path", () => {
		const d = tick({
			frontier: [
				buildRow(
					"wfc",
					1,
					"implement",
					buildWrites("docs/doc-map.md", "CLAUDE.md"),
				),
				buildRow(
					"wfc",
					2,
					"implement",
					buildWrites("docs/doc-map.md", "CLAUDE.md"),
				),
			],
		});
		expect(launched(d)).toEqual(["wfc#1", "wfc#2"]);
		expect(d.skipped).toEqual([]);
	});

	it("reads one file in two checkouts as no clash", () => {
		const d = tick({
			frontier: [
				buildRow("wfc", 1, "implement", buildWrites("scripts/a.js")),
				buildRow("other", 2, "implement", buildWrites("scripts/a.js")),
			],
		});
		expect(launched(d)).toEqual(["wfc#1", "other#2"]);
	});

	it("still fills every slot, in rank order, where only clashing rows remain", () => {
		const d = tick({
			freeSlots: 3,
			frontier: [
				buildRow("wfc", 1, "implement", buildWrites("scripts/a.js")),
				buildRow("wfc", 2, "implement", {
					...buildWrites("scripts/b.js"),
					heldBy: {
						paths: ["scripts/b.js"],
						session: "Implement 9",
						sessionId: "s-9",
					},
				}),
				buildRow("wfc", 3, "implement", buildWrites("scripts/a.js")),
				buildRow("wfc", 4, "implement", buildWrites("scripts/a.js")),
			],
		});
		expect(launched(d)).toEqual(["wfc#1", "wfc#2", "wfc#3"]);
		expect(d.skipped).toEqual([
			{
				root: "wfc",
				number: 4,
				why: "clashes on scripts/a.js with #1 launched this tick",
			},
		]);
	});
});

describe("readParkers (#3773)", () => {
	const Other = "/home/u/other";
	const Wfc = "/home/u/wfc";
	const parked = (root: string, number: number) =>
		buildRow(root, number, "implement", {
			labels: ["takes:implement", "parked"],
		});
	const buildMarker = (
		sessionId: string,
		writtenAt: number,
		cwd: string | null,
	) => ({
		issues: [5],
		sessionId,
		writtenAt,
		job: { seat: "/s2", jobId: `j-${sessionId}`, cwd },
	});

	it("takes the newest marker listing a parked row, resuming in its cwd, else the checkout holding it", () => {
		const read: string[] = [];
		const readMarkers = (root: string) => {
			read.push(root);
			return root === Wfc
				? [buildMarker("s-old", 1, "/old"), buildMarker("s-new", 2, "/new")]
				: [{ ...buildMarker("s-o", 1, null), limitParks: 2, cause: "LIMIT" }];
		};
		const frontier = [
			parked(Wfc, 5),
			{ ...parked(Wfc, 5), number: 6 },
			buildRow(Wfc, 5),
			parked(Other, 5),
			parked(Wfc, 5),
		];
		expect(readParkers(frontier, readMarkers)).toEqual([
			expect.objectContaining({
				root: Wfc,
				sessionId: "s-new",
				resumeCwd: "/new",
			}),
			{
				root: Other,
				number: 5,
				sessionId: "s-o",
				job: { seat: "/s2", jobId: "j-s-o", cwd: null },
				resumeCwd: Other,
				limitParks: 2,
				parkCause: "LIMIT",
			},
			expect.objectContaining({ root: Wfc, sessionId: "s-new" }),
		]);
		expect(read).toEqual([Wfc, Other]);
	});
});

describe("a held checkout's gate judgement beside another's frontier (#5766)", () => {
	const judgements = [{ root: "dv", number: 532, prompt: "/triage 532" }];
	const lastAct = NOW - HOUR;
	const holdsOf = {
		"probe-held": { holds: [{ root: "dv", kind: "probe" }] },
		"breaker-open": { breakerRoom: { dv: 0 } },
		"unproven-held": {
			history: [0, 1, 2].map((i) => ({
				root: "dv",
				issues: [90 + i],
				jobId: `j${i}`,
				launchedAt: lastAct + 1 + i,
				finishedAt: null,
			})),
			lastActAt: { dv: lastAct, wfc: NOW },
		},
	};

	it.each(Object.entries(holdsOf))(
		"reads the frontier where the %s checkout's judgement is all it weighed, and launches the other's row",
		(_, held) => {
			const first = tick({ ...held, frontier: [], judgements, freeSlots: 5 });
			expect(first.launches).toEqual([]);
			expect(isFrontierDependent(first)).toBe(true);
			const d = tick({
				...held,
				frontier: [buildRow("wfc", 1)],
				judgements,
				freeSlots: 5,
			});
			expect(launched(d)).toEqual(["wfc#1"]);
		},
	);

	it.each([
		["no free slot", { freeSlots: 0 }],
		["a stop", { stopRequested: true }],
		["a founder pause", { paused: { by: "founder", at: NOW } }],
		["no seat with room", { seats: [buildSeat("~/.claude3", 100, 20)] }],
	])("reads no frontier past %s, which no candidate weighs in", (_, over) => {
		expect(
			isFrontierDependent(tickOrStop({ frontier: [], judgements, ...over })),
		).toBe(false);
	});
});

describe("decideTick on a workspace its seat does not trust (#5921)", () => {
	const untrustedWhy = (d: ReturnType<typeof tick>) =>
		d.skipped.filter(isUntrustedSkip);

	it("skips the untrusted repo's row before slots, giving its slot to the next row, the act named", () => {
		const d = tick({
			mode: "normal",
			freeSlots: 1,
			frontier: [buildRow("dv", 1), buildRow("wfc", 2)],
			seats: [buildSeat("/s1", 10, 10)],
			untrusted: [{ seat: "/s1", root: "dv" }],
		});
		expect(launched(d)).toEqual(["wfc#2"]);
		const [held] = untrustedWhy(d);
		expect(held?.number).toBe(1);
		expect(held?.why).toContain("`cd dv && CLAUDE_CONFIG_DIR=/s1 claude`");
	});

	it("weighs a parked row's trust on the seat it resumes on, not the launch seat", () => {
		const parked = buildRow("wfc", 2, "implement", {
			labels: ["takes:implement", "parked"],
			parkedAt: "2026-10-18T09:00:00Z",
		});
		const on = (untrusted: { seat: string; root: string }[]) =>
			tick({
				mode: "normal",
				freeSlots: 1,
				frontier: [parked, buildRow("wfc", 1)],
				seats: [buildSeat("/s1", 10, 10), buildSeat("/s2", 40, 20, null)],
				typedSeat: "/s2",
				parkers: [
					{
						root: "wfc",
						number: 2,
						job: { seat: "/s2", jobId: "j2" },
						sessionId: "s-2",
						resumeCwd: "wfc",
					},
				],
				untrusted,
			});
		const held = on([{ seat: "/s2", root: "wfc" }]);
		expect(launched(held)).toEqual(["wfc#1"]);
		expect(held.launches[0].seat).toBe("/s1");
		expect(untrustedWhy(held).map((s) => s.number)).toEqual([2]);
		const resumed = on([{ seat: "/s1", root: "wfc" }]);
		expect(launched(resumed)).toEqual(["wfc#2"]);
		expect(resumed.launches[0].parkedRoute).toEqual({
			resume: { seat: "/s2", sessionId: "s-2", cwd: "wfc" },
		});
	});

	it("holds a gate judgement into an untrusted repo, launching the frontier row", () => {
		const d = tick({
			mode: "normal",
			freeSlots: 1,
			frontier: [buildRow("wfc", 1)],
			judgements: [{ root: "dv", number: 532, prompt: "/triage 532" }],
			seats: [buildSeat("/s1", 10, 10)],
			untrusted: [{ seat: "/s1", root: "dv" }],
		});
		expect(launched(d)).toEqual(["wfc#1"]);
		expect(untrustedWhy(d).map((s) => s.number)).toEqual([532]);
	});

	it("idles naming the trust hold where it skipped every row, and keeps a checkout hold's idle beside one", () => {
		const all = tick({
			mode: "normal",
			frontier: [buildRow("dv", 1), buildRow("dv", 2)],
			seats: [buildSeat("/s1", 10, 10)],
			untrusted: [{ seat: "/s1", root: "dv" }],
		});
		expect(all.idle).toEqual(
			buildIdle("every launchable repo is untrusted on its seat", ": dv"),
		);
		const beside = tick({
			mode: "normal",
			frontier: [buildRow("dv", 1), buildRow("wfc", 2)],
			seats: [buildSeat("/s1", 10, 10)],
			untrusted: [{ seat: "/s1", root: "dv" }],
			holds: [{ root: "wfc", kind: "probe" }],
		});
		expect(beside.idle?.reason).toBe("a probe hold stops every launch");
	});

	it("idles naming the Duet hold where every row it could launch is held (#8314)", () => {
		const d = tick({
			mode: "normal",
			frontier: [{ ...buildRow("wfc", 1), duetHeld: true }],
			seats: [buildSeat("/s1", 10, 10)],
		});
		expect(d.idle).toEqual(buildIdle("held for today's Duet dispatch"));
	});

	it("names only the untrusted repo, as where it skips every row, where rows no loop launches skip beside it (#7112)", () => {
		const d = tick({
			mode: "normal",
			frontier: [buildRow("dv", 1), buildRow("wfc", 2, "human")],
			seats: [buildSeat("/s1", 10, 10)],
			untrusted: [{ seat: "/s1", root: "dv" }],
		});
		expect(d.idle).toEqual(
			buildIdle("every launchable repo is untrusted on its seat", ": dv"),
		);
	});
});
