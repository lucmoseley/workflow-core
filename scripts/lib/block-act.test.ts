// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
	blockAct,
	buildLimitParkWhy,
	nextTryAt,
	RESUME_CAP,
} from "./block-act.js";
import { pickMoveSeat } from "./refill-decide.js";

const NOW = Date.parse("2026-10-24T03:00:00Z");
const LIMIT_HOLD_BOUND_DAYS = 8;
const MIN = 60 * 1000;
const DAY = 24 * 60 * MIN;

const buildBlock = (
	cause: import("./block-cause.js").Cause,
	minutes: number,
) => ({
	cause,
	since: NOW - minutes * MIN,
});

describe("the cause→act table", () => {
	it("QUESTION: away stops on the first tick; normal waits at any age", () => {
		expect(blockAct(buildBlock("QUESTION", 0), "away", NOW)).toBe(
			"stop-and-park",
		);
		for (const minutes of [0, 60, 10 * 24 * 60])
			expect(blockAct(buildBlock("QUESTION", minutes), "normal", NOW)).toBe(
				"wait",
			);
	});

	it("PERMISSION: away stops on the first tick; normal waits at any age", () => {
		expect(blockAct(buildBlock("PERMISSION", 0), "away", NOW)).toBe(
			"stop-and-park",
		);
		for (const minutes of [0, 60, 10 * 24 * 60])
			expect(blockAct(buildBlock("PERMISSION", minutes), "normal", NOW)).toBe(
				"wait",
			);
	});

	it("LOCKED_OUT: attaches to its probe hold in either mode, on the first tick (#4228)", () => {
		expect(blockAct(buildBlock("LOCKED_OUT", 0), "away", NOW)).toBe(
			"attach-to-hold",
		);
		expect(blockAct(buildBlock("LOCKED_OUT", 0), "normal", NOW)).toBe(
			"attach-to-hold",
		);
	});

	for (const cause of ["OTHER_DIALOG", "UNKNOWN"] as const)
		it(`${cause}: none in either mode`, () => {
			expect(blockAct(buildBlock(cause, 600), "away", NOW)).toBe("none");
			expect(blockAct(buildBlock(cause, 600), "normal", NOW)).toBe("none");
		});
});

describe("the LIMIT row (#3735)", () => {
	const buildReading = (
		seat: string,
		session: number,
		fits: number | null = 1,
	) => ({
		seat,
		week: 50,
		session,
		weekFull: false,
		sessionFull: session >= 100,
		sessionResets: null,
		weekResets: null,
		readAt: NOW,
		weekRead: { percent: 50, atMs: NOW },
		fits,
	});
	const moveSeatOf = ({ seat }: { seat: string | null }) =>
		seat === null ? null : { seat };
	const buildLimited = (
		seats: ReturnType<typeof buildReading>[],
		over = {},
	) => ({
		cause: "LIMIT" as const,
		since: NOW - 10 * MIN,
		seat: "own",
		movePick: moveSeatOf(
			pickMoveSeat({
				seats,
				launchSeat: null,
				ownSeat: "own",
				since: NOW - 10 * MIN,
				now: NOW,
			}),
		),
		...over,
	});

	for (const mode of ["away", "normal"] as const) {
		it(`${mode}: holds a session while its limit holds and nothing has room`, () => {
			expect(
				blockAct(buildLimited([buildReading("own", 100, null)]), mode, NOW),
			).toBe("hold");
		});

		it(`${mode}: resumes a live session once its seat reads open`, () => {
			expect(blockAct(buildLimited([buildReading("own", 10)]), mode, NOW)).toBe(
				"resume-in-place",
			);
		});

		it(`${mode}: moves a session onto an overflow key on its own seat's dir (#3736)`, () => {
			const onKey = { movePick: { seat: "own", keyVar: "K2" } };
			expect(blockAct(buildLimited([], onKey), mode, NOW)).toBe("move");
		});

		it(`${mode}: waits once held, until its seat reads open and a slot is free`, () => {
			const shut = buildLimited([buildReading("own", 100, null)], {
				held: true,
			});
			expect(blockAct(shut, mode, NOW)).toBe("wait");
			const open = [buildReading("own", 10)];
			expect(blockAct(buildLimited(open, { held: true }), mode, NOW)).toBe(
				"wait",
			);
			expect(
				blockAct(buildLimited(open, { held: true, slotFree: true }), mode, NOW),
			).toBe("resume-in-place");
		});

		it(`${mode}: moves where the walk goes to another seat, one held only into a free slot (#3734)`, () => {
			const seats = [buildReading("own", 100, null), buildReading("other", 10)];
			expect(blockAct(buildLimited(seats), mode, NOW)).toBe("move");
			expect(blockAct(buildLimited(seats, { held: true }), mode, NOW)).toBe(
				"wait",
			);
			expect(
				blockAct(
					buildLimited(seats, { held: true, slotFree: true }),
					mode,
					NOW,
				),
			).toBe("move");
		});

		it(`${mode}: holds a move until its next try is due, and moves one held past the bound rather than parking it (#3734)`, () => {
			const seats = [buildReading("own", 100, null), buildReading("other", 10)];
			const spaced = buildLimited(seats, { nextAt: NOW + MIN });
			expect(blockAct(spaced, mode, NOW)).toBe("hold");
			expect(blockAct(spaced, mode, NOW + MIN)).toBe("move");
			const old = NOW - 9 * 24 * 60 * MIN;
			const pastBound = { held: true, heldAt: old, slotFree: true };
			expect(blockAct(buildLimited(seats, pastBound), mode, NOW)).toBe("move");
		});

		it(`${mode}: parks one whose moves failed or bought no reply to the cap (#3734)`, () => {
			const seats = [buildReading("own", 100, null), buildReading("other", 10)];
			const failed = { held: true, slotFree: true, tries: RESUME_CAP };
			expect(blockAct(buildLimited(seats, failed), mode, NOW)).toBe(
				"stop-and-park",
			);
			expect(
				blockAct(buildLimited(seats, { dryResumes: RESUME_CAP }), mode, NOW),
			).toBe("stop-and-park");
		});

		it(`${mode}: holds until a re-blocked session's next try is due`, () => {
			const open = [buildReading("own", 10)];
			const b = buildLimited(open, { nextAt: NOW + MIN });
			expect(blockAct(b, mode, NOW)).toBe("hold");
			expect(blockAct(b, mode, NOW + MIN)).toBe("resume-in-place");
		});

		it(`${mode}: parks a held session whose resumes failed to the cap, and no other (#3790)`, () => {
			const open = [buildReading("own", 10)];
			const at = (tries: number, over = {}) =>
				buildLimited(open, { held: true, slotFree: true, tries, ...over });
			expect(blockAct(at(RESUME_CAP - 1), mode, NOW)).toBe("resume-in-place");
			expect(blockAct(at(RESUME_CAP), mode, NOW)).toBe("stop-and-park");
			expect(blockAct(at(RESUME_CAP, { held: false }), mode, NOW)).toBe(
				"resume-in-place",
			);
		});

		it(`${mode}: parks a session held past the bound that cannot resume, and stays held within it (#3793)`, () => {
			const weekShut = { ...buildReading("own", 100, null), weekFull: true };
			const heldFor = (ms: number) =>
				buildLimited([weekShut], { held: true, heldAt: NOW - ms });
			expect(blockAct(heldFor(7 * DAY), mode, NOW)).toBe("wait");
			const bound = LIMIT_HOLD_BOUND_DAYS * DAY;
			expect(blockAct(heldFor(bound - 1), mode, NOW)).toBe("wait");
			expect(blockAct(heldFor(bound), mode, NOW)).toBe("stop-and-park");
			const open = buildLimited([buildReading("own", 10)], {
				held: true,
				heldAt: NOW - bound,
				slotFree: true,
			});
			expect(blockAct(open, mode, NOW)).toBe("resume-in-place");
		});

		it(`${mode}: parks a session, held or live, at the cap of resumes that bought no reply (#3792)`, () => {
			const open = [buildReading("own", 10)];
			const at = (dryResumes: number, over = {}) =>
				buildLimited(open, { dryResumes, ...over });
			expect(blockAct(at(RESUME_CAP - 1), mode, NOW)).toBe("resume-in-place");
			expect(blockAct(at(RESUME_CAP), mode, NOW)).toBe("stop-and-park");
			expect(
				blockAct(at(RESUME_CAP, { held: true, slotFree: true }), mode, NOW),
			).toBe("stop-and-park");
		});
	}

	it("names the first cap reached, and none below every cap (#3800)", () => {
		const weekShut = { ...buildReading("own", 100, null), weekFull: true };
		const atAll = {
			held: true,
			tries: RESUME_CAP,
			dryResumes: RESUME_CAP,
			heldAt: NOW - LIMIT_HOLD_BOUND_DAYS * DAY,
		};
		const capOf = (over: Record<string, unknown>) =>
			buildLimitParkWhy(buildLimited([weekShut], over), NOW);
		expect(capOf(atAll)).toBe(`${RESUME_CAP} failed resumes or moves`);
		expect(capOf({ ...atAll, tries: RESUME_CAP - 1 })).toBe(
			`${RESUME_CAP} resumes or moves in a row with no reply`,
		);
		expect(
			capOf({ ...atAll, tries: RESUME_CAP - 1, dryResumes: RESUME_CAP - 1 }),
		).toBe(`held on its limit past the ${LIMIT_HOLD_BOUND_DAYS}-day bound`);
		expect(capOf({ held: true, tries: RESUME_CAP - 1 })).toBeUndefined();
	});
});

describe("the API_ERROR row (#2359)", () => {
	const buildTransient = (over = {}) => ({
		cause: "API_ERROR" as const,
		sub: "transient" as const,
		since: NOW,
		...over,
	});

	it("auth and invalid_request park at once, in either mode", () => {
		for (const sub of ["auth", "invalid_request"] as const)
			for (const mode of ["away", "normal"] as const)
				expect(blockAct({ ...buildTransient(), sub }, mode, NOW)).toBe(
					"stop-and-park",
				);
	});

	it("a billing stop resumes 1 min after the stop in normal mode (#5479)", () => {
		expect(
			blockAct(buildTransient({ billing: true }), "normal", NOW + MIN),
		).toBe("resume");
	});

	it("a transient stop resumes on the first tick that reads it", () => {
		expect(blockAct(buildTransient(), "normal", NOW)).toBe("resume");
	});

	it("meets about 1, 5, 15 and 30 min from the stop, then every 30 min", () => {
		const first = NOW + MIN;
		const due = [1];
		let at = first;
		for (let tries = 1; tries < 7; tries++) {
			at = nextTryAt(tries, at);
			due.push((at - NOW) / MIN);
		}
		expect(due).toEqual([1, 5, 15, 30, 60, 90, 120]);
	});

	it("waits for the next due try, then resumes it", () => {
		const b = buildTransient({ tries: 2, nextAt: NOW + 15 * MIN });
		expect(blockAct(b, "normal", NOW + 15 * MIN - 1)).toBe("wait");
		expect(blockAct(b, "normal", NOW + 15 * MIN)).toBe("resume");
	});

	it("holds one blocked again past the retry cycle until its next try, once", () => {
		const b = (over = {}) =>
			buildTransient({
				tries: 2,
				triedAt: NOW,
				nextAt: NOW + 10 * MIN,
				...over,
			});
		expect(blockAct(b(), "away", NOW + 4 * MIN - 1)).toBe("wait");
		expect(blockAct(b(), "away", NOW + 4 * MIN)).toBe("hold");
		expect(blockAct(b({ held: true }), "away", NOW + 4 * MIN)).toBe("wait");
		expect(blockAct(b({ typing: true }), "away", NOW + 4 * MIN)).toBe("wait");
		expect(blockAct(b(), "away", NOW + 10 * MIN)).toBe("resume");
	});

	it("makes no resume while a typed one awaits its check, but still parks", () => {
		const b = buildTransient({ tries: 1, nextAt: NOW, typing: true });
		expect(blockAct(b, "normal", NOW)).toBe("wait");
		expect(blockAct({ ...b, tries: RESUME_CAP }, "normal", NOW)).toBe(
			"stop-and-park",
		);
	});

	it("parks when the try past the cap falls due, in either mode", () => {
		const at = (tries: number) =>
			buildTransient({ tries, nextAt: NOW + 2 * MIN });
		expect(blockAct(at(RESUME_CAP - 1), "normal", NOW + 2 * MIN)).toBe(
			"resume",
		);
		expect(blockAct(at(RESUME_CAP), "normal", NOW + MIN)).toBe("wait");
		for (const mode of ["away", "normal"] as const)
			expect(blockAct(at(RESUME_CAP), mode, NOW + 2 * MIN)).toBe(
				"stop-and-park",
			);
	});

	it("away, parks at the first 07:00 after the stop; normal resumes on", () => {
		const night = new Date(2026, 9, 24, 23, 0).getTime();
		const b = buildTransient({ since: night, tries: 3, nextAt: night });
		const before = new Date(2026, 9, 25, 6, 59).getTime();
		const morning = new Date(2026, 9, 25, 7, 0).getTime();
		expect(blockAct(b, "away", before)).toBe("resume");
		expect(blockAct(b, "away", morning)).toBe("park-at-morning");
		expect(blockAct(b, "normal", morning)).toBe("resume");
	});

	it("a stop after 07:00 runs to the next day's 07:00", () => {
		const stop = new Date(2026, 9, 25, 7, 30).getTime();
		const b = buildTransient({ since: stop, tries: 1, nextAt: stop });
		expect(blockAct(b, "away", new Date(2026, 9, 25, 8, 0).getTime())).toBe(
			"resume",
		);
	});
});

describe("the RESUMED_IDLE row (#2659, #2978)", () => {
	const buildIdle = (minutes: number, tries?: number) => ({
		cause: "RESUMED_IDLE" as const,
		since: NOW - minutes * MIN,
		...(tries === undefined ? {} : { tries }),
	});

	it("waits 5 min from the restart row, then resumes, in either mode", () => {
		for (const mode of ["away", "normal"] as const) {
			expect(blockAct(buildIdle(5), mode, NOW - 1)).toBe("wait");
			expect(blockAct(buildIdle(5), mode, NOW)).toBe("resume");
		}
	});

	it("types once more into one still idle 5 min after its first typed resume", () => {
		expect(blockAct(buildIdle(4, 1), "away", NOW)).toBe("wait");
		for (const mode of ["away", "normal"] as const)
			expect(blockAct(buildIdle(5, 1), mode, NOW)).toBe("resume");
	});

	it("hands off one still idle 5 min after its second typed resume", () => {
		expect(blockAct(buildIdle(4, 2), "away", NOW)).toBe("wait");
		for (const mode of ["away", "normal"] as const)
			expect(blockAct(buildIdle(5, 2), mode, NOW)).toBe("handoff-relaunch");
	});
});

describe("the SYNTHETIC_STOP row (#5322)", () => {
	const buildStop = (minutes: number, tries?: number, typing?: boolean) => ({
		cause: "SYNTHETIC_STOP" as const,
		since: NOW - minutes * MIN,
		...(tries === undefined ? {} : { tries }),
		...(typing ? { typing } : {}),
	});

	it("waits the 5-min quiet window, then resumes, in either mode", () => {
		for (const mode of ["away", "normal"] as const) {
			expect(blockAct(buildStop(5), mode, NOW - 1)).toBe("wait");
			expect(blockAct(buildStop(5), mode, NOW)).toBe("resume");
		}
	});

	it("waits on a typed resume not yet seen", () => {
		expect(blockAct(buildStop(30, 1, true), "normal", NOW)).toBe("wait");
	});

	it("resumes twice, then leaves the stop", () => {
		expect(blockAct(buildStop(5, 1), "normal", NOW)).toBe("resume");
		expect(blockAct(buildStop(5, 2), "normal", NOW)).toBe("none");
	});
});
