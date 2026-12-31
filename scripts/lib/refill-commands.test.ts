// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	buildSeatsLine,
	buildSeatsView,
	buildSetPlanJson,
	buildStatusJson,
	buildStatusLines,
	foreseeSeat,
	planSet,
	planStart,
} from "./refill-commands.js";
import {
	buildAwayConfig,
	buildIssuesGoal,
	buildNormalConfig,
	buildRecord,
	DV,
	type Launch,
	MH,
	MIN,
	NOW,
	WFC,
} from "./refill-loop-fixture.ts";
import { loopStateOf } from "./refill-state-testkit.ts";

type LimitHeld = import("./refill-limits.js").LimitHeld;
type Block = import("./block-act.js").Block;

const NO_SEATS = {
	readings: [],
	next: null,
	wait: "every seat is spent",
	passedOver: [],
	callerSeat: null,
};

const NO_CONCURRENCY = {
	live: null,
	working: null,
	printRuns: null,
	waiting: [],
	listingReadAt: null,
	room: null,
};

describe("what status prints", () => {
	const control = {
		runFrom: NOW - 60 * MIN,
		stopRequested: false,
		seats: ["/home/u/.claude3", "/home/u/.claude2"],
		scope: buildNormalConfig(
			[WFC, MH],
			buildIssuesGoal(["workflow-core", 116], ["workflow-core", 117]),
		),
	};
	const state = {
		launches: [
			buildRecord({
				launchedAt: NOW - 150 * MIN,
				prompt: "/implement 2",
				finishedAt: NOW - 100 * MIN,
			}),
			buildRecord({ launchedAt: NOW - 120 * MIN, prompt: "/implement 1" }),
			buildRecord({ launchedAt: NOW - 30 * MIN, finishedAt: NOW }),
		],
		lastTick: { at: NOW, summary: "idle: no free slot" },
		stopped: {
			at: NOW - 200 * MIN,
			reason: "control-damaged",
			detail: "/c is damaged",
		},
		held: [],
		reviewRunOn: null,
		launchCount: null,
		handedOff: null,
		overflowStart: null,
		goalProgress: null,
		probeBrokenRoots: [],
		seatTriedAt: {},
		loggedOut: {},
	};
	const served = [WFC, MH];

	it("gives start and launches since the start, with no stop older than the run", () => {
		const out = buildStatusLines({
			seats: NO_SEATS,
			now: NOW,
			control,
			state,
			pid: 123,
			served,
		}).join("\n");
		expect(out).toContain("running, pid 123");
		expect(out).not.toContain("stops by");
		expect(out).toContain(
			`launches:  1 since ${new Date(control.runFrom).toISOString()}, 1 running, 0 parked`,
		);
		expect(out).toContain("/implement 1  running");
		expect(out).not.toContain("/implement 2");
		expect(out).toContain("/implement 42  finished");
		expect(out).not.toContain("session ");
		expect(out).toContain("idle: no free slot");
		expect(out).not.toContain("last stop:");
	});
	it("gives the last stop where no process runs", () => {
		const out = buildStatusLines({
			seats: NO_SEATS,
			now: NOW,
			control,
			state,
			pid: null,
			served,
		}).join("\n");
		expect(out).toContain("last stop:");
		expect(out).toContain("control-damaged — /c is damaged");
		expect(out).not.toContain("died:");
	});
	it("counts a park the loop stopped as parked, and says it stopped it (#2699)", () => {
		const stopped = buildRecord({
			launchedAt: NOW - 20 * MIN,
			prompt: "/implement 9",
			finishedAt: NOW,
			parkStopped: NOW - MIN,
		});
		const out = buildStatusLines({
			seats: NO_SEATS,
			now: NOW,
			control,
			state: { ...state, launches: [...state.launches, stopped] },
			pid: 123,
			served,
		}).join("\n");
		expect(out).toContain(
			`launches:  2 since ${new Date(control.runFrom).toISOString()}, 1 running, 1 parked`,
		);
		expect(out).toContain("/implement 9  parked, stopped");
	});

	it("lists the last tick's skipped rows, ten and a count past them (#2561)", () => {
		const skipped = Array.from({ length: 12 }, (_, i) => ({
			root: WFC,
			number: 100 + i,
			why: i === 0 ? "parked" : "already running",
		}));
		const lines = buildStatusLines({
			seats: NO_SEATS,
			now: NOW,
			control,
			state: {
				...state,
				lastTick: { at: NOW, summary: "idle: nothing launchable", skipped },
			},
			pid: 123,
			served,
		});
		const listed = lines.filter((l) => l.startsWith("  skipped "));
		expect(listed).toHaveLength(10);
		expect(listed[0]).toBe("  skipped workflow-core #100 parked");
		expect(lines).toContain("  … and 2 more skipped");
	});

	it("lists the last tick's clash skips ahead of its other skips (#4355)", () => {
		const skipped = [
			{ root: WFC, number: 1, why: "already running" },
			{
				root: WFC,
				number: 2,
				why: "clashes on a.js with #3 launched this tick",
			},
		];
		const lines = buildStatusLines({
			seats: NO_SEATS,
			now: NOW,
			control,
			state: {
				...state,
				lastTick: { at: NOW, summary: "launch", skipped },
			},
			pid: 123,
			served,
		});
		expect(lines.filter((l) => l.startsWith("  skipped "))).toEqual([
			"  skipped workflow-core #2 clashes on a.js with #3 launched this tick",
			"  skipped workflow-core #1 already running",
		]);
	});

	it("reads back only well-formed skipped rows from the state file", () => {
		const parsed = loopStateOf({
			lastTick: {
				at: NOW,
				summary: "idle: nothing launchable",
				skipped: [
					{ root: WFC, number: 1, why: "parked" },
					{ root: WFC, number: "2", why: "parked" },
					null,
				],
			},
		});
		expect(parsed.lastTick?.skipped).toEqual([
			{ root: WFC, number: 1, why: "parked" },
		]);
		expect(loopStateOf({ lastTick: { at: NOW } }).lastTick).toBeNull();
	});

	it("shows a launch's session id where captured (#2311)", () => {
		const out = buildStatusLines({
			seats: NO_SEATS,
			now: NOW,
			control,
			state: {
				...state,
				launches: [buildRecord({ launchedAt: NOW, sessionId: "sess-9" })],
			},
			pid: 123,
			served,
		}).join("\n");
		expect(out).toContain(
			"/implement 42  running  on /home/u/.claude3  session sess-9",
		);
	});

	it("names the mode, the repos and the goal", () => {
		const out = buildStatusLines({
			seats: NO_SEATS,
			now: NOW,
			control,
			state,
			pid: 123,
			served,
		}).join("\n");
		expect(out).toContain("mode:      normal");
		expect(out).toContain("repos:     workflow-core, mantahostels");
		expect(out).toContain(
			'goal:      issues "workflow-core#116,workflow-core#117": workflow-core#116, workflow-core#117',
		);
		const awayOut = buildStatusLines({
			seats: NO_SEATS,
			now: NOW,
			control: { ...control, scope: buildAwayConfig([DV]) },
			state,
			pid: 123,
			served,
		}).join("\n");
		expect(awayOut).toContain("mode:      away");
		expect(awayOut).toContain("repos:     workflow-core, mantahostels");
		expect(awayOut).toContain("goal:      none");
	});

	it("says a requested stop is pending while the loop still runs", () => {
		const out = buildStatusLines({
			seats: NO_SEATS,
			now: NOW,
			control: { ...control, stopRequested: true },
			state,
			pid: 123,
			served,
		}).join("\n");
		expect(out).toContain("at its next tick, on request");
	});

	it("says when the loop is not running or never started", () => {
		const out = buildStatusLines({
			seats: NO_SEATS,
			now: NOW,
			control: null,
			state: {
				launches: [],
				lastTick: null,
				stopped: null,
				held: [],
				reviewRunOn: null,
				launchCount: null,
				handedOff: null,
				overflowStart: null,
				goalProgress: null,
				probeBrokenRoots: [],
				seatTriedAt: {},
				loggedOut: {},
			},
			pid: null,
			served: [],
		});
		expect(out).toEqual([
			"refill loop: not running",
			"never started on this machine",
		]);
	});
});

describe("the launch lines status shows (#2850)", () => {
	const statusOf = (launches: Launch[]) =>
		buildStatusLines({
			seats: NO_SEATS,
			now: NOW,
			control: {
				runFrom: NOW - 60 * MIN,
				stopRequested: false,
				seats: [],
				scope: buildNormalConfig([DV]),
			},
			state: {
				launches,
				lastTick: null,
				stopped: null,
				held: [],
				reviewRunOn: null,
				launchCount: null,
				handedOff: null,
				overflowStart: null,
				goalProgress: null,
				probeBrokenRoots: [],
				seatTriedAt: {},
				loggedOut: {},
			},
			pid: 1,
			served: [DV],
		}).join("\n");

	it("shows a resumed-idle launch's idle start, and its resumes once made", () => {
		expect(statusOf([buildRecord({ idleSince: NOW - 3 * MIN })])).toContain(
			"resumed-idle since 2026-10-18T11:57:00.000Z, not yet resumed",
		);
		expect(
			statusOf([
				buildRecord({
					idleSince: NOW - 9 * MIN,
					idleResumes: { tries: 1, triedAt: NOW - 4 * MIN },
				}),
			]),
		).toContain(
			"resumed-idle since 2026-10-18T11:51:00.000Z, resumed 1 times, last at 2026-10-18T11:56:00.000Z",
		);
	});

	it("shows a launch a restart killed (#3880)", () => {
		const stepResume = {
			cause: "bootKilled",
			at: NOW,
			sessionId: "s",
			cwd: "/",
			tries: 0,
		} as const;
		expect(statusOf([buildRecord({ stepResume })])).toContain(
			"killed by a restart, resumed through admission",
		);
	});

	it("shows a launch stopped under the swap hold, and when (#3093)", () => {
		const stepResume = {
			cause: "swapHeld",
			at: NOW - 6 * MIN,
			sessionId: "s",
			cwd: "/",
			tries: 0,
		} as const;
		expect(statusOf([buildRecord({ stepResume })])).toContain(
			"stopped under the swap hold since 2026-10-18T11:54:00.000Z, resumed through admission once it clears",
		);
	});

	it("shows a launch stopped on its seat's limit, past the launch window (#3735)", () => {
		const limitHeld: LimitHeld = {
			at: NOW - 6 * MIN,
			sessionId: "s",
			cwd: "/",
			limit: { bar: "weekly", resets: "2026-10-20T00:00:00.000Z" },
		};
		expect(statusOf([buildRecord({ limitHeld })])).toContain(
			"stopped since 2026-10-18T11:54:00.000Z on its weekly limit (reset 2026-10-20T00:00:00.000Z), resumed once its seat reads under the cut",
		);
	});

	it("shows an API-error launch's tries and its next try's time", () => {
		const block: Block = {
			cause: "API_ERROR",
			sub: "transient",
			since: NOW - 8 * MIN,
		};
		expect(statusOf([buildRecord({ block })])).toContain(
			"0 of 16 tries, next at 2026-10-18T11:52:00.000Z",
		);
		expect(
			statusOf([
				buildRecord({
					block,
					resumes: { tries: 2, triedAt: NOW - 2 * MIN, nextAt: NOW + 8 * MIN },
				}),
			]),
		).toContain("2 of 16 tries, next at 2026-10-18T12:08:00.000Z");
		expect(
			statusOf([
				buildRecord({
					block,
					resumes: {
						tries: 1,
						triedAt: NOW - MIN,
						nextAt: NOW + 4 * MIN,
						attachAt: NOW - MIN,
					},
				}),
			]),
		).toContain("1 of 16 tries, its typed resume being checked");
	});

	it("counts a resumed-idle launch as running", () => {
		expect(statusOf([buildRecord({ idleSince: NOW - MIN })])).toContain(
			"1 running, 0 parked",
		);
	});

	it("lists a parked, resuming, resumed-idle or hand-off-owed launch behind ten newer finished ones", () => {
		const newer = Array.from({ length: 10 }, (_, i) =>
			buildRecord({
				prompt: `/implement ${100 + i}`,
				launchedAt: NOW - (20 - i) * MIN,
				finishedAt: NOW - MIN,
			}),
		);
		const older = [
			buildRecord({
				prompt: "/implement 1",
				launchedAt: NOW - 50 * MIN,
				parked: true,
			}),
			buildRecord({
				prompt: "/implement 2",
				launchedAt: NOW - 49 * MIN,
				block: { cause: "API_ERROR", sub: "transient", since: NOW },
			}),
			buildRecord({
				prompt: "/implement 3",
				launchedAt: NOW - 48 * MIN,
				idleSince: NOW - MIN,
			}),
			buildRecord({
				prompt: "/implement 4",
				launchedAt: NOW - 47 * MIN,
				finishedAt: NOW,
			}),
			buildRecord({
				prompt: "/implement 5",
				launchedAt: NOW - 46 * MIN,
				parkStopped: NOW - MIN,
			}),
			buildRecord({
				prompt: "/implement 6",
				launchedAt: NOW - 45 * MIN,
				handOffTries: 1,
			}),
		];
		const out = statusOf([...older, ...newer]);
		for (const prompt of [
			"/implement 1  parked",
			"/implement 2",
			"/implement 3",
			"/implement 5  parked, stopped",
			"/implement 6",
		])
			expect(out).toContain(prompt);
		expect(out).not.toContain("/implement 4");
		expect(out).toContain("/implement 100");
	});
});

describe("a launch row's seat and reason (#3732)", () => {
	const control = {
		runFrom: NOW - 60 * MIN,
		stopRequested: false,
		seats: [],
		scope: buildNormalConfig([DV]),
	};
	const buildStateOf = (launches: Launch[]) => ({
		launches,
		lastTick: null,
		stopped: null,
		held: [],
		reviewRunOn: null,
		launchCount: null,
		handedOff: null,
		overflowStart: null,
		goalProgress: null,
		probeBrokenRoots: [],
		seatTriedAt: {},
		loggedOut: {},
	});
	const seat = `${process.env.HOME}/.claude2`;
	const chosen = buildRecord({ seat, reason: "chosen plan" });

	it("names the seat as a tilde path and why it was picked, in status", () => {
		const out = buildStatusLines({
			seats: NO_SEATS,
			now: NOW,
			control,
			state: buildStateOf([chosen]),
			pid: 1,
			served: [DV],
		}).join("\n");
		expect(out).toContain("running  on ~/.claude2 (chosen plan)");
	});

	it("reads moved from <seat> on a moved session's row, on the seat it went to (#3734)", () => {
		const moved = buildRecord({
			seat,
			reason: "moved from ~/.claude3",
		});
		const out = buildStatusLines({
			seats: NO_SEATS,
			now: NOW,
			control,
			state: buildStateOf([moved]),
			pid: 1,
			served: [DV],
		}).join("\n");
		expect(out).toContain("on ~/.claude2 (moved from ~/.claude3)");
	});

	it("gives the same seat and reason in status --json, null on an older record", () => {
		const json = buildStatusJson({
			seats: NO_SEATS,
			control,
			state: buildStateOf([chosen, buildRecord({ seat })]),
			pid: 1,
			codeSha: null,
			candidates: [],
			burnMode: { on: false, disagreeing: [], error: null },
			overflow: [],
			concurrency: NO_CONCURRENCY,
			now: NOW,
		});
		expect(json.running).toBe(true);
		expect(
			json.launches.map((l: { seat: string; reason: string | null }) => [
				l.seat,
				l.reason,
			]),
		).toEqual([
			["~/.claude2", "chosen plan"],
			["~/.claude2", null],
		]);
	});
});

describe("status --json for the panel (#3873)", () => {
	const jsonOf = (state: object) =>
		buildStatusJson({
			seats: NO_SEATS,
			control: null,
			state: {
				launches: [],
				lastTick: null,
				stopped: null,
				held: [],
				reviewRunOn: null,
				launchCount: null,
				handedOff: null,
				overflowStart: null,
				goalProgress: null,
				probeBrokenRoots: [],
				seatTriedAt: {},
				loggedOut: {},
				...state,
			},
			pid: 1,
			codeSha: "abc1234",
			candidates: [],
			burnMode: { on: false, disagreeing: [], error: null },
			overflow: [],
			concurrency: NO_CONCURRENCY,
			now: 0,
		});

	it("carries the code sha, and the last tick's summary and waiting reason", () => {
		const json = jsonOf({
			lastTick: {
				at: 5,
				summary: "idle: no free slot",
				idle: { reason: "no free slot", detail: "" },
			},
		});
		expect(json.codeSha).toBe("abc1234");
		expect(json.lastTick).toEqual({
			at: 5,
			summary: "idle: no free slot",
			idle: { reason: "no free slot", detail: "" },
			paused: false,
			planWait: null,
		});
	});

	it("marks a tick that idled on a pause, and says no stop is asked with no control", () => {
		const idle = { reason: "paused by", detail: " founder" };
		const json = jsonOf({ lastTick: { at: 5, summary: "s", idle } });
		expect(json.lastTick?.paused).toBe(true);
		expect(json.stopRequested).toBe(false);
	});

	it("carries the last tick's allowance wait, so the panel shows a full week's (#3859)", () => {
		const planWait = { resets: NOW + 60 * MIN };
		const json = jsonOf({
			lastTick: {
				at: 5,
				summary: "s",
				idle: { reason: "a plan resets", detail: "" },
				planWait,
			},
		});
		expect(json.lastTick?.planWait).toEqual(planWait);
	});

	it("reads a tick with no waiting reason, and no tick, as null", () => {
		expect(jsonOf({}).lastTick).toBeNull();
		expect(
			jsonOf({ lastTick: { at: 5, summary: "launched" } }).lastTick?.idle,
		).toBeNull();
	});
});

describe("a handed-off launch (#2659)", () => {
	it("reads a handed-off launch's state for status", () => {
		const out = buildStatusLines({
			seats: NO_SEATS,
			now: NOW,
			control: {
				runFrom: NOW - 60 * MIN,
				stopRequested: false,
				seats: [],
				scope: buildNormalConfig([DV]),
			},
			state: {
				launches: [
					buildRecord({
						finishedAt: NOW,
						handedOff: NOW,
						launchedAt: NOW - MIN,
					}),
				],
				lastTick: null,
				stopped: null,
				held: [],
				reviewRunOn: null,
				launchCount: null,
				handedOff: null,
				overflowStart: null,
				goalProgress: null,
				probeBrokenRoots: [],
				seatTriedAt: {},
				loggedOut: {},
			},
			pid: 1,
			served: [DV],
		}).join("\n");
		expect(out).toContain("handed off: stopped idle after its host's restart");
	});
});

describe("the seats: line (#3733)", () => {
	const ceilings = { week: 97, session: 90 };
	const buildSeat = (
		dir: string,
		week: number | null,
		session: number | null,
		over: {
			fits?: number | null;
			weekResets?: number;
			fresh?: boolean;
			sessionResets?: string;
			weekRead?: { percent: number | null; atMs: number | null };
		} = {},
	) => ({
		seat: `${process.env.HOME}/${dir}`,
		week,
		session,
		weekFull: week === 100,
		sessionFull: session === 100,
		sessionResets: null,
		weekResets: null,
		readAt: NOW - 12 * MIN,
		weekRead: { percent: week, atMs: NOW },
		fits: 1,
		fresh: true,
		...over,
	});
	const lineOf = (
		seats: Parameters<typeof buildSeatsView>[0]["seats"],
		launchSeat: string | null = null,
		rest: {
			overflow?: {
				seat: string;
				fits: number | null;
				spentUntil: null;
				why: null;
			}[];
			callerSeat?: string;
		} = {},
	) =>
		buildSeatsLine(
			buildSeatsView({
				billingStops: [],
				now: 0,
				seats,
				overflow: rest.overflow ?? [],
				launchSeat,
				ceilings,
				...(rest.callerSeat ? { callerSeat: rest.callerSeat } : {}),
			}),
			NOW,
		);

	it("gives readings, the chosen plan and both limits failing on a seat passed over", () => {
		const chosen = buildSeat(".claude3", 40, 20);
		const spent = buildSeat(".claude2", 98, 95, { fits: 0 });
		expect(lineOf([spent, chosen], chosen.seat)).toBe(
			"seats:     ~/.claude3 week 40% 5h 20%, ~/.claude2 week 98% 5h 95%; next ~/.claude3 (chosen plan); passed over ~/.claude2 week 98% ≥ 97%, 5h 95% ≥ 90%",
		);
	});

	it("names only the limit that fails, and the soonest-reset reason", () => {
		const chosen = buildSeat(".claude3", 98, 20, { fits: 0 });
		const other = buildSeat(".claude2", 40, 20);
		expect(lineOf([chosen, other], chosen.seat)).toBe(
			"seats:     ~/.claude3 week 98% 5h 20%, ~/.claude2 week 40% 5h 20%; next ~/.claude2 (soonest reset); passed over ~/.claude3 week 98% ≥ 97%",
		);
	});

	it("names a seat no limit fails on only where the walk passed it, saying why", () => {
		const capped = buildSeat(".claude3", 80, 20, { fits: 0 });
		const unread = buildSeat(".claude2", null, null, {
			fits: null,
			fresh: false,
		});
		const open = buildSeat(".claude4", 40, 20);
		const behind = buildSeat(".claude5", 40, 20);
		expect(lineOf([capped, unread, open, behind])).toBe(
			"seats:     ~/.claude3 week 80% 5h 20%, ~/.claude2 week unread 5h unread, ~/.claude4 week 40% 5h 20%, ~/.claude5 week 40% 5h 20%; next ~/.claude4 (soonest reset); passed over ~/.claude3 cap fits no launch; passed over ~/.claude2 unread",
		);
	});

	it("says why no seat is next, listing every limit", () => {
		const a = buildSeat(".claude3", 100, 95, { fits: null });
		expect(lineOf([a])).toBe(
			"seats:     ~/.claude3 week 100% 5h 95%; next none (every seat is spent); passed over ~/.claude3 week 100% ≥ 97%, 5h 95% ≥ 90%",
		);
	});

	it("takes an overflow seat once every plan seat is weekly-full", () => {
		const full = buildSeat(".claude3", 100, 20, { fits: null });
		const overflow = [
			{
				seat: full.seat,
				keyVar: "K3",
				fits: 2,
				spentUntil: null,
				why: null,
			},
		];
		expect(lineOf([full], null, { overflow })).toContain(
			"next ~/.claude3 key=K3 (overflow); passed over ~/.claude3 week 100% ≥ 97%",
		);
	});

	it("adds the seat /pick-next's own launches went on, for start", () => {
		const open = buildSeat(".claude3", 40, 20);
		expect(
			lineOf([open], null, { callerSeat: `${process.env.HOME}/.claude2` }),
		).toBe(
			"seats:     ~/.claude3 week 40% 5h 20%; next ~/.claude3 (soonest reset); /pick-next's launches ~/.claude2 (its caller's seat)",
		);
	});

	it("marks a seat read off a stale cache with its age", () => {
		const stale = buildSeat(".claude3", 40, 20, { fresh: false });
		expect(lineOf([stale])).toContain(
			"~/.claude3 week 40% 5h 20% (read 12m ago); next ~/.claude3",
		);
	});

	it("names each overflow seat the walk passed by its key, once every plan seat is weekly-full, keys on one dir told apart (#4196)", () => {
		const full = buildSeat(".claude3", 100, 20, { fits: null });
		const buildRow = (
			keyVar: string,
			fits: number,
			spentUntil: string | null,
		) => ({
			seat: full.seat,
			keyVar,
			fits,
			spentUntil,
			why: null,
		});
		const overflow = [
			buildRow("K2", 0, "2026-11-20"),
			buildRow("K3", 2, null),
			buildRow("K4", 2, null),
		];
		const out = buildSeatsLine(
			buildSeatsView({
				billingStops: [],
				now: 0,
				seats: [full],
				overflow,
				launchSeat: null,
				ceilings,
			}),
			NOW,
		);
		expect(out).toContain(
			"next ~/.claude3 key=K3 (overflow); passed over ~/.claude3 week 100% ≥ 97%; passed over ~/.claude3 key=K2 exhausted until 2026-11-20",
		);
		expect(out).not.toContain("key=K4");
	});

	it("tells an overflow pick from the plan seat on its dir (#3693)", () => {
		const full = buildSeat(".claude3", 100, 20);
		const view = buildSeatsView({
			billingStops: [],
			now: 0,
			seats: [full],
			overflow: [
				{
					seat: full.seat,
					keyVar: "K3",
					fits: 2,
					spentUntil: null,
					why: null,
				},
			],
			launchSeat: null,
			ceilings,
		});
		expect(view.next).toEqual({
			seat: "~/.claude3",
			keyVar: "K3",
			reason: "overflow",
		});
		expect(view.passedOver.map((p) => p.seat)).toEqual(["~/.claude3"]);
	});

	it("leaves overflow seats out while a plan seat is not weekly-full", () => {
		const open = buildSeat(".claude3", 40, 20);
		const overflow = [
			{
				seat: open.seat,
				keyVar: "K3",
				fits: null,
				spentUntil: null,
				why: "a plan seat is not weekly-full",
			},
		];
		const view = buildSeatsView({
			billingStops: [],
			now: 0,
			seats: [open],
			overflow,
			launchSeat: null,
			ceilings,
		});
		expect(view.passedOver).toEqual([]);
	});

	it("never names a billing-barred plan as next, and says why it was passed over (#8717)", () => {
		const unbarred = buildSeat(".claude3", 40, 20);
		expect(lineOf([unbarred], unbarred.seat)).toContain(
			"next ~/.claude3 (chosen plan)",
		);
		const barred = buildSeat(".claude3", 40, 20);
		const other = buildSeat(".claude2", 40, 20);
		const view = buildSeatsView({
			seats: [barred, other],
			overflow: [],
			launchSeat: barred.seat,
			ceilings,
			billingStops: [{ seat: barred.seat, since: NOW }],
			now: NOW,
		});
		expect(view.next).toEqual({ seat: "~/.claude2", reason: "soonest reset" });
		expect(view.passedOver).toEqual([
			{ seat: "~/.claude3", limits: [], hold: "billing stop" },
		]);
	});

	it("keeps a billing-barred plan's own hold where it has one (#8717)", () => {
		const out = {
			...buildSeat(".claude3", 40, 20, { fits: 0 }),
			loggedOut: true,
		};
		const view = buildSeatsView({
			seats: [out, buildSeat(".claude2", 40, 20)],
			overflow: [],
			launchSeat: out.seat,
			ceilings,
			billingStops: [{ seat: out.seat, since: NOW }],
			now: NOW,
		});
		expect(view.passedOver).toEqual([
			{ seat: "~/.claude3", limits: [], hold: "logged out" },
		]);
	});

	it("gives a wait in tilde paths", () => {
		const held = buildSeat(".claude3", 95, 100, {
			fits: null,
			sessionResets: "3pm",
		});
		const view = buildSeatsView({
			billingStops: [],
			now: 0,
			seats: [held],
			overflow: [],
			launchSeat: null,
			ceilings,
		});
		expect(view.wait).toBe(
			"the 5-hour bar is full on ~/.claude3 until its 5-hour reset 3pm",
		);
	});

	it("carries the week's last figure and read time on each reading", () => {
		const view = buildSeatsView({
			billingStops: [],
			now: 0,
			seats: [buildSeat(".claude3", null, null, { fits: null, fresh: false })],
			overflow: [],
			launchSeat: null,
			ceilings,
		});
		expect(view.readings[0].weekRead).toEqual({
			percent: null,
			at: new Date(NOW).toISOString(),
		});
	});

	it("says on each reading whether its seat is logged out (#8551)", () => {
		const view = buildSeatsView({
			billingStops: [],
			now: 0,
			seats: [
				buildSeat(".claude3", 40, 20),
				{ ...buildSeat(".claude2", null, null, { fits: 0 }), loggedOut: true },
			],
			overflow: [],
			launchSeat: null,
			ceilings,
		});
		expect(
			Object.fromEntries(view.readings.map((r) => [r.seat, r.loggedOut])),
		).toEqual({ "~/.claude3": false, "~/.claude2": true });
	});

	it("gives no read time on a week that carries none", () => {
		const unstamped = buildSeat(".claude3", 100, null, {
			fits: null,
			fresh: false,
			weekRead: { percent: 100, atMs: null },
		});
		const view = buildSeatsView({
			billingStops: [],
			now: 0,
			seats: [unstamped],
			overflow: [],
			launchSeat: null,
			ceilings,
		});
		expect(view.readings[0].weekRead.at).toBeNull();
	});

	describe("a seat foreseen off its cache", () => {
		const reset = new Date(NOW + 60 * MIN).toISOString();
		const buildBar = (
			percent: number | null,
			trust: string,
			resetsAt = reset,
		) => ({
			percent,
			severity: null,
			resetsAt,
			fetchedAtMs: NOW - 12 * MIN,
			trust,
		});
		it("keeps the week's figure with only the 5-hour bar stale", () => {
			const out = foreseeSeat({
				reading: buildSeat(".claude3", 62, null),
				bars: {
					weekly_all: buildBar(62, "fresh"),
					session: buildBar(10, "stale"),
				} as never,
				sizeCap: () => 1,
				ceilings,
				now: NOW,
			});
			expect(out).toMatchObject({ fresh: false, week: 62 });
		});

		const foresee = (
			week: number | null,
			session: number | null,
			bars: { weekly_all: unknown; session: unknown },
			cap: number | null = 1,
		) => {
			const asked: string[] = [];
			const out = foreseeSeat({
				reading: buildSeat(".claude3", week, session),
				bars: bars as never,
				sizeCap: () => {
					asked.push("cap");
					return cap;
				},
				ceilings,
				now: NOW,
			});
			return { out, asked };
		};
		const fresh = {
			weekly_all: buildBar(98, "fresh"),
			session: buildBar(20, "fresh"),
		};

		it("sizes a fresh seat past the cut as a tick does, so the pick agrees", () => {
			const { out } = foresee(98, 20, fresh);
			expect(out.fits).toBe(1);
			const line = lineOf([out], out.seat);
			expect(line).toContain("next ~/.claude3 (chosen plan)");
			expect(line).not.toContain("passed over");
		});

		it("passes over a fresh seat past the cut that the cap floors, naming the limit", () => {
			const { out } = foresee(98, 20, fresh, 0);
			expect(lineOf([out])).toContain("passed over ~/.claude3 week 98% ≥ 97%");
		});

		it("sizes no fresh seat with a full bar", () => {
			const { out, asked } = foresee(100, 20, fresh);
			expect(out.fits).toBeNull();
			expect(asked).toEqual([]);
		});

		it("counts a stale bar at its last percent, fitting under the cut", () => {
			const { out, asked } = foresee(null, null, {
				weekly_all: buildBar(40, "stale"),
				session: buildBar(20, "stale"),
			});
			expect(out).toMatchObject({
				week: 40,
				session: 20,
				fits: 1,
				fresh: false,
			});
			expect(asked).toEqual([]);
		});

		it("fits no launch on a stale bar past the cut", () => {
			const { out } = foresee(null, null, {
				weekly_all: buildBar(98, "stale"),
				session: buildBar(20, "stale"),
			});
			expect(out).toMatchObject({ week: 98, fits: 0, fresh: false });
		});

		it("reads a stale bar whose window has reset as unread", () => {
			const past = new Date(NOW - MIN).toISOString();
			const { out } = foresee(null, null, {
				weekly_all: buildBar(98, "stale", past),
				session: buildBar(20, "stale"),
			});
			expect(out).toMatchObject({ week: null, session: 20, fits: null });
		});
	});
});

describe("planSet's resume with no process (#3861)", () => {
	const control = {
		runFrom: 5,
		stopRequested: false,
		seats: ["/seat"],
		scope: buildAwayConfig(["/repo"], buildIssuesGoal(["/repo", 7])),
	};
	const NowMs = 100;
	const resume = (over: Record<string, unknown>, running: boolean) =>
		planSet(
			{ control: { ...control, ...over }, damaged: null },
			{ pause: false },
			{
				running,
				now: NowMs,
				readExclusionWhy: () => null,
				isOptedOut: () => false,
			},
		);

	it.each([
		["crashed", {}],
		["stopped by command", { stopRequested: true, stopRequestedAt: 6 }],
		["paused", { paused: { by: "founder", at: 6 } }],
		[
			"paused and stopped",
			{ paused: { by: "founder", at: 6 }, stopRequested: true },
		],
	])("starts from the stored settings where it %s", (_name, over) => {
		const plan = resume(over, false);
		const expected = { ...control, runFrom: NowMs };
		expect(plan).toMatchObject({ write: expected, startFrom: expected });
		const { write } = plan as { write: object };
		expect(write).not.toHaveProperty("paused");
		expect(write).not.toHaveProperty("stopRequestedAt");
	});

	it("starts nothing beside a running loop, paused or not", () => {
		expect(resume({ paused: { by: "founder", at: 6 } }, true)).toMatchObject({
			startFrom: null,
		});
		expect(resume({}, true)).toMatchObject({ write: null, startFrom: null });
	});
});

describe("a set's switch to away (#3870)", () => {
	it("dates the switch now, so only a later prompt reads as his return", () => {
		const back = {
			runFrom: 5,
			stopRequested: false,
			seats: ["/s"],
			scope: buildNormalConfig(["/repo"]),
		};
		const plan = planSet(
			{ control: back, damaged: null },
			{ mode: "away" },
			{
				running: true,
				now: NOW,
				readExclusionWhy: () => null,
				isOptedOut: () => false,
			},
		);
		expect(plan).toMatchObject({
			write: {
				scope: { mode: "away", repos: ["/repo"] },
				away: { since: NOW },
			},
			lines: ["mode:      away"],
		});
	});
});

describe("a set's plan to launch on (#8686)", () => {
	const seats = ["/h/.claude2", "/h/.claude3"];
	const setPlan = (launchOn: string, launchSeat?: string) =>
		planSet(
			{
				control: {
					runFrom: 1,
					stopRequested: false,
					seats,
					scope: { mode: "normal", repos: [], goal: null },
					...(launchSeat ? { launchSeat } : {}),
				},
				damaged: null,
			},
			{ launchOn },
			{
				running: true,
				now: 5,
				readExclusionWhy: () => null,
				isOptedOut: () => false,
			},
		);

	it("stores the plan it names", () => {
		expect(setPlan("/h/.claude3", "/h/.claude2")).toMatchObject({
			write: { launchSeat: "/h/.claude3" },
			lines: ["launch on: /h/.claude3"],
		});
	});

	it("writes nothing for the plan already chosen", () => {
		expect(setPlan("/h/.claude3", "/h/.claude3")).toMatchObject({
			write: null,
		});
	});

	it("refuses a plan the loop does not launch on, naming those it does", () => {
		expect(setPlan("/h/.claude9")).toMatchObject({
			refused: { remedy: "it takes /h/.claude2 or /h/.claude3" },
		});
	});
});

describe("a set unticks a repo its owner opted out (#4188)", () => {
	const control = {
		runFrom: 5,
		stopRequested: false,
		seats: ["/s"],
		scope: buildNormalConfig(["/h/core", "/h/books"]),
	};
	const set = (ask: object) =>
		planSet({ control, damaged: null }, ask, {
			running: true,
			now: 7,
			readExclusionWhy: () => null,
			isOptedOut: (r) => r === "/h/books",
		});

	it("drops it from the ticked set whatever the set asked, and says so", () => {
		expect(set({ pause: true })).toMatchObject({
			write: { scope: { repos: ["/h/core"] }, paused: { by: "founder" } },
			lines: expect.arrayContaining(["unticked:  books (opted out)"]),
		});
	});
});

describe("the launch hold a manual /pick-next takes (#4354)", () => {
	const control = {
		runFrom: 5,
		stopRequested: false,
		seats: ["/s"],
		scope: buildNormalConfig([WFC]),
	};
	const Minute = 60_000;
	const set = (
		from: Parameters<typeof planSet>[0]["control"],
		ask: object,
		running = true,
	) =>
		planSet({ control: from, damaged: null }, ask, {
			running,
			now: 7,
			readExclusionWhy: () => null,
			isOptedOut: () => false,
		}) as {
			write: (typeof control & Record<string, unknown>) | null;
			lines: string[];
			startFrom: unknown;
		};
	const S1 = "0f6c2a9e-3b1d-4e57-9a28-7c4d1e5b6f30";
	const hold = { holder: S1, until: 7 + 20 * Minute };

	it("holds for the minutes asked, naming its end, and starts no process", () => {
		const plan = set(control, { holdMinutes: 20, holder: S1 }, false);
		expect(plan.write?.launchHold).toEqual(hold);
		expect(plan.lines).toEqual([
			`launches held by a manual /pick-next until ${new Date(hold.until).toISOString()}`,
		]);
		expect(plan.startFrom).toBeNull();
	});

	it("releases a hold, and says so where none stands", () => {
		expect(
			set({ ...control, launchHold: hold }, { holdMinutes: null }).write,
		).not.toHaveProperty("launchHold");
		expect(set(control, { holdMinutes: null })).toMatchObject({
			write: null,
			lines: ["unchanged: no launch hold"],
		});
	});

	it("leaves a live hold another session took, and releases its own or a lapsed one", () => {
		const held = { ...control, launchHold: hold };
		expect(set(held, { holdMinutes: null, holder: "s2" })).toMatchObject({
			write: null,
			lines: [expect.stringContaining("unchanged: another session's hold")],
		});
		expect(
			set(held, { holdMinutes: null, holder: S1 }).write,
		).not.toHaveProperty("launchHold");
		const lapsed = { ...control, launchHold: { holder: S1, until: 7 } };
		expect(
			set(lapsed, { holdMinutes: null, holder: "s2" }).write,
		).not.toHaveProperty("launchHold");
	});

	it("leaves a founder's pause as it stands through a hold and its release", () => {
		const paused = { ...control, paused: { by: "founder", at: 3 } };
		const held = set(paused, { holdMinutes: 20 }).write;
		expect(held?.paused).toEqual({ by: "founder", at: 3 });
		const released = set(held, { holdMinutes: null }).write;
		expect(released?.paused).toEqual({ by: "founder", at: 3 });
		expect(released?.runFrom).toBe(5);
	});

	it("shows on status while live, and not once past its end", () => {
		const statusAt = (now: number) =>
			buildStatusLines({
				control: { ...control, launchHold: hold },
				state: loopStateOf({}),
				pid: 1,
				served: [WFC],
				seats: NO_SEATS,
				now,
			}).join("\n");
		expect(statusAt(8)).toContain("launches held by a manual /pick-next");
		expect(statusAt(hold.until)).not.toContain("launches held");
	});

	it("names a script's hold by the script (#5905)", () => {
		const plan = set(control, {
			holdMinutes: 20,
			holder: "wsl-disk-compaction",
		});
		expect(plan.lines).toEqual([
			`launches held by wsl-disk-compaction until ${new Date(hold.until).toISOString()}`,
		]);
	});
});

describe("planStart (#3868)", () => {
	const root = "/h/core";
	const stored = {
		runFrom: 5,
		stopRequested: false,
		seats: ["/seat"],
		scope: { mode: "away" as const, repos: ["/h/manta"], goal: null },
	};
	const context = {
		pid: null as number | null,
		now: 100,
		root,
		seats: ["/file-seat"],
		seatErrors: [] as string[],
		stopped: null as { at: number; reason: string; detail: string } | null,
		unlessStopped: true,
		readExclusionWhy: () => null,
		isOptedOut: (_root: string) => false,
	};
	const buildSound = (control: object | null = stored) =>
		({ control, damaged: null }) as Parameters<typeof planStart>[0];
	const plan = (
		read: Parameters<typeof planStart>[0],
		over: Partial<typeof context> = {},
	) => planStart(read, {}, { ...context, ...over });
	const selfStop = { at: 6, reason: "control-damaged", detail: "garbled" };
	const explicit = { at: 6, reason: "explicit", detail: "asked" };

	it.each([
		["a crash", {}, stored],
		["a stop the loop recorded for itself", { stopped: selfStop }, stored],
	])(
		"under unlessStopped starts as it was after %s, writing nothing",
		(_n, over, c) => {
			expect(plan(buildSound(c), over)).toEqual({
				write: null,
				control: stored,
				action: "start",
				lines: [],
			});
		},
	);

	it("under unlessStopped leaves an explicit stop, however it is recorded", () => {
		for (const [control, over] of [
			[stored, { stopped: explicit }],
			[{ ...stored, stopRequested: true, stopRequestedAt: 6 }, {}],
			[{ ...stored, stopRequested: true }, { stopped: selfStop }],
		] as const) {
			expect(plan(buildSound(control), over)).toMatchObject({
				write: null,
				action: "stopped",
				lines: [expect.stringContaining(": left stopped;")],
			});
		}
	});

	it("starts a first loop on a fresh control, this checkout ticked", () => {
		expect(plan(buildSound(null))).toMatchObject({
			action: "start",
			write: {
				seats: ["/file-seat"],
				scope: { mode: "normal", repos: [root], goal: null },
			},
		});
	});

	it("unticks a stored repo its owner opted out while the loop was down (#4188)", () => {
		expect(
			plan(buildSound(), { unlessStopped: false, isOptedOut: () => true }),
		).toMatchObject({ action: "start", write: { scope: { repos: [] } } });
	});

	it("takes the seat file's seats only where a plain start ends a stop with no process", () => {
		const plain = { unlessStopped: false };
		expect(plan(buildSound(), plain)).toMatchObject({
			action: "start",
			write: { seats: ["/file-seat"], runFrom: 100 },
		});
		expect(plan(buildSound(), { ...plain, pid: 9 })).toEqual({
			write: null,
			control: stored,
			action: "running",
			lines: ["refill loop running: pid 9"],
		});
	});

	it("restarts a stopped loop from its stored repos, goal, mode and pause, ending the stop", () => {
		const paused = { by: "founder" as const, at: 4 };
		const stopped = {
			...stored,
			scope: buildAwayConfig(["/h/manta"], buildIssuesGoal(["/h/manta", 5])),
			stopRequested: true,
			stopRequestedAt: 6,
			paused,
		};
		const out = plan(buildSound(stopped), { unlessStopped: false });
		expect(out).toMatchObject({
			action: "start",
			write: {
				scope: stopped.scope,
				paused,
				runFrom: 100,
				stopRequested: false,
			},
		});
		expect((out as { write: object }).write).not.toHaveProperty(
			"stopRequestedAt",
		);
	});

	it("ends a stop still pending beside a running loop, so a boot resumes it", () => {
		const pending = { ...stored, stopRequested: true, stopRequestedAt: 6 };
		const { write } = plan(buildSound(pending), {
			unlessStopped: false,
			pid: 9,
		}) as { write: object };
		expect(write).toMatchObject({ stopRequested: false });
		expect(write).not.toHaveProperty("stopRequestedAt");
	});

	it("refuses a seat file only where it would write seats", () => {
		const seatErrors = ["refill-seats:2: missing cycle-day="];
		for (const [read, over] of [
			[buildSound(), { pid: 9, unlessStopped: false }],
			[buildSound(), {}],
		] as const) {
			expect(plan(read, { ...over, seatErrors })).not.toHaveProperty("refused");
		}
		for (const [read, over] of [
			[buildSound(null), {}],
			[buildSound(), { unlessStopped: false }],
		] as const) {
			expect(plan(read, { ...over, seatErrors })).toEqual({
				refused: {
					reason: `the seat file refuses\n  ${seatErrors[0]}`,
					remedy: null,
					box: null,
				},
				exitCode: 2,
			});
		}
	});

	it("names a damaged control a plain start replaces, and refuses it under unlessStopped", () => {
		const read = { control: null, damaged: "control is damaged: x" };
		expect(plan(read, { unlessStopped: false })).toMatchObject({
			action: "start",
			lines: ["control is damaged: x; fresh settings written"],
		});
		expect(plan(read)).toEqual({
			refused: {
				reason: "control is damaged: x",
				remedy: "`start` rewrites it",
				box: null,
			},
			exitCode: 1,
		});
	});
});

describe("buildSetPlanJson (#3968)", () => {
	const warning = { reason: "not running", remedy: "later", box: null };
	const plan = {
		write: null,
		startFrom: null,
		pauseSet: null,
		lines: ["paused:    no"],
		warning,
	};

	it("adds what a start said to what the write said", () => {
		expect(
			buildSetPlanJson(plan, { lines: ["refill loop started: pid 7"] }),
		).toEqual({
			refused: null,
			warning,
			lines: ["paused:    no", "refill loop started: pid 7"],
		});
	});

	it("calls a process that would not start a warning, the write having landed", () => {
		expect(buildSetPlanJson(plan, { error: "no ref" })).toEqual({
			refused: null,
			warning: {
				reason: "not started: no ref",
				remedy: "run `start` once it is fixed",
				box: null,
			},
			lines: ["paused:    no"],
		});
	});
});
