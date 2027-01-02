const path = require("node:path");
const { LAST_RESUME_OFFSET_MS } = require("./block-act.js");
const { WAITING_LABEL } = require("./frontier-order.js");
const { buildAgeText } = require("./hold-age.js");
const { newestMarkerListing, PARKED_LABEL } = require("./parked.js");
const {
	buildSeatLabel,
	buildSeatName,
	isSameSeat,
	seatIdOf,
} = require("./refill-seats.js");
const { shellQuote } = require("./sh-quote.mts");
const { loneCommandOf, TAKES_PREFIX } = require("./takes-label.js");
const { withoutStamps } = require("./stamp-paths.js");
const { buildRowPrompt } = require("./unclosed-launch.js");
const { RELEASE_BUMP_LABEL } = require("./issue-origin.js");
const { isLandingRepair } = require("./landing-repair.mts");
const { UUID } = require("./session-uuid.js");
const { marksOf } = require("./launch-marks.mts");
const {
	BREAKER_OPEN,
	BREAKER_TRIAL,
	buildLaunchRoom,
	PROBE_HELD,
	UNPROVEN_LIMIT,
	UNPROVEN_HELD,
} = require("./launch-room.js");

/** @type {"unread"} */
const UNREAD = "unread";
const FULL = 100;
const BILLING_SKIP_MS = LAST_RESUME_OFFSET_MS;
const NOTHING_LAUNCHABLE = "nothing launchable";
const SHORTLIST_FAILED = "shortlist failed in";
const NO_FREE_SLOT = "no free slot";
const NO_PLAN_ROOM = "no plan has room right now";
const FIVE_HOUR_FULL = "the 5-hour bar is full on";
const LOGGED_OUT_SEATS = "logged out:";
const LIMIT_HELD_WAIT =
	"every seat is spent; a limit-held session waits on one";
const RESUME_DUE_WAIT = "every seat is spent; a resume is due";
const RESUMES_TAKE_SLOTS = "resumes take every free slot";
const UNPROVEN_CAP = `${UNPROVEN_LIMIT} launches since the last act are running`;
const CHECKOUTS_HELD = "every launchable checkout is held";
const UNTRUSTED_HELD = "every launchable repo is untrusted on its seat";
const OVERFLOW_SPENT = "every plan seat is weekly-full"; // ruling:R7738-691
const PLAN_RESETS = "a plan resets";
const PAUSED = "paused by";
const LAUNCH_HELD = "launches held by";
const PICK_NEXT_HOLDER = "a manual /pick-next";
const PROBE_HOLD_WAIT = "a probe hold stops every launch";
const ALREADY_RUNNING = "already running";
const DUET_HELD = "held for today's Duet dispatch";
const CLASH_PREFIX = "clashes on ";
/** @param {Skip} s */
const isClashSkip = (s) => s.why.startsWith(CLASH_PREFIX);
const UNTRUSTED_PREFIX = "workspace untrusted on ";
/** @param {Skip} s */
const isUntrustedSkip = (s) => s.why.startsWith(UNTRUSTED_PREFIX);
/** @param {SeatRoot} at */
const buildUntrustedWhy = ({ seat, root }) =>
	`${UNTRUSTED_PREFIX}${buildSeatName(seat)}: run \`cd ${shellQuote(root)} && CLAUDE_CONFIG_DIR=${shellQuote(seat)} claude\` once and accept the trust prompt`;

/**
 * @typedef {import("./shortlist-parse.js").ShortlistRow & {root: string,
 *   writeSet?: string[], heldBy?: HeldBy, duetHeld?: boolean}} MergedRow
 */
/** @typedef {{paths: string[], session: string, sessionId: string|null}} HeldBy */
/** @typedef {import("./retro-bundles.js").RetroLaunch & {root: string}} MergedBundle */

/**
 * @typedef {object} SeatReading
 * @property {string} seat
 * @property {number|null} week
 * @property {number|null} session
 * @property {boolean} weekFull
 * @property {boolean} sessionFull
 * @property {string|null} sessionResets
 * @property {number|null} weekResets
 * @property {number} readAt
 * @property {{percent: number|null, atMs: number|null, rolled?: boolean}} weekRead
 * @property {true} [loggedOut]
 */

/** @typedef {SeatReading & {fits: number|null}} SizedSeat */

/**
 * @typedef {object} OverflowReading
 * @property {string|null} seat
 * @property {string} [keyVar]
 * @property {number|null} fits
 * @property {number} [headroomUsd]
 * @property {string|null} spentUntil
 * @property {string|null} why
 */

/** @typedef {LaunchRecordFields & LaunchMarks} LaunchRecord */
/** @typedef {import("./launch-marks.mts").LaunchMarks} LaunchMarks */
/** @typedef {import("./launch-marks.mts").LaunchMarkFlags} LaunchMarkFlags */

/**
 * @typedef {object} LaunchRecordFields
 * @property {string} root
 * @property {number[]} issues
 * @property {string} [prompt]
 * @property {number} launchedAt
 * @property {number} [relaunchedAt]
 * @property {number} [slotTakenAt]
 * @property {string|null} [jobId]
 * @property {{resumedAt?: number}} [limitHeld]
 * @property {number|null} finishedAt
 * @property {Record<string, number>|typeof UNREAD} [acts]
 * @property {true} [nothingToRepeat]
 * @property {number} [parkStopped]
 * @property {SeatReason} [reason]
 */

/**
 * @typedef {"chosen plan" | "soonest reset" | "overflow"
 *   | "parked session's seat" | `moved from ${string}`} SeatReason
 */

/** @typedef {{seat: string, since: number}} SeatLeft */

/**
 * @typedef {object} TickInput
 * @property {number} now
 * @property {"normal"|"away"} mode
 * @property {number} runFrom
 * @property {boolean} stopRequested
 * @property {Pause} [paused]
 * @property {LaunchHold} [launchHold]
 * @property {string|null} [controlDamaged]
 * @property {MergedRow[]} frontier
 * @property {MergedBundle[]} retroBundles
 * @property {{root: string, issues: number[]}[]} running
 * @property {number} freeSlots
 * @property {string|null} [launchSeat]
 * @property {string|null} [typedSeat]
 * @property {SizedSeat[]} seats
 * @property {OverflowReading[]} [overflow]
 * @property {LaunchRecord[]} history
 * @property {Record<string, number>} lastActAt
 * @property {Record<string, number>} [breakerRoom]
 * @property {import("./gate-sweep.js").Judgement[]} [judgements]
 * @property {{root: string, error: string}[]} [failedShortlists]
 * @property {ParkerReading[]} [parkers]
 * @property {string[]} [limitHeldLines]
 * @property {HeldResume[]} [resumable]
 * @property {TickHold[]} [holds]
 * @property {BillingStop[]} [billingStops]
 * @property {SeatRoot[]} [untrusted]
 */

/** @typedef {{seat: string, root: string}} SeatRoot */

/** @typedef {{seat: string, since: number}} BillingStop */

/**
 * @typedef {{root: string, kind: "probe"|"park", issue: number|null,
 *   raisedAt: number|null}} TickHold
 */

/** @typedef {{since: number}} AwaySwitch */

/** @typedef {{by: string, at: number}} Pause */

/** @typedef {{holder: string|null, until: number}} LaunchHold */

/**
 * @param {LaunchHold|undefined} hold
 * @param {number} now
 */
const liveLaunchHold = (hold, now) =>
	hold !== undefined && hold.until > now ? hold : undefined;

/**
 * @param {{paused?: Pause, launchHold?: LaunchHold}} barring
 * @param {number} now
 */
const isLaunchBarred = ({ paused, launchHold }, now) =>
	paused !== undefined || liveLaunchHold(launchHold, now) !== undefined;

/**
 * @param {{stopRequested?: boolean, paused?: Pause,
 *   launchHold?: LaunchHold}|null} control
 * @param {number} now
 * @returns {string|null}
 */
function buildControlBarText(control, now) {
	if (control === null) return "the loop's control file is unreadable";
	if (isStopRequested(control)) return "a stop was requested";
	if (control.paused) return buildPauseText(control.paused);
	const hold = liveLaunchHold(control.launchHold, now);
	return hold ? buildLaunchHoldText(hold) : null;
}

/** @param {string|null|undefined} holder */
const isSessionHolder = (holder) =>
	typeof holder === "string" && UUID.test(holder);

/** @param {{stopRequested?: boolean}|null} control */
const isStopRequested = (control) => control?.stopRequested !== false;

/** @param {string|null} holder */
const buildHolderName = (holder) =>
	holder === null || isSessionHolder(holder) ? PICK_NEXT_HOLDER : holder;

/** @param {LaunchHold} hold */
const buildLaunchHoldIdle = ({ holder, until }) =>
	buildIdle(
		LAUNCH_HELD,
		` ${buildHolderName(holder)} until ${new Date(until).toISOString()}`,
	);

/** @param {LaunchHold} hold */
const buildLaunchHoldText = (hold) => buildIdleText(buildLaunchHoldIdle(hold));

/**
 * @typedef {{jobId: string, seat: string, keyVar?: string, root: string, at: number,
 *   line: string, parked?: true, to?: string}} HeldResume
 */

/** @typedef {LaunchFields & LaunchMarks} Launch */

/**
 * @typedef {object} LaunchFields
 * @property {string} root
 * @property {number[]} issues
 * @property {string} prompt
 * @property {string} seat
 * @property {string} [keyVar]
 * @property {SeatReason} reason
 * @property {({resume: ResumeTarget}|{afresh: string}) & {limitParks?: number}} [parkedRoute]
 */

/**
 * @typedef {object} ParkerReading
 * @property {string} root
 * @property {number} number
 * @property {string} sessionId
 * @property {import("./parked.js").ParkJob|null} job
 * @property {string} resumeCwd
 * @property {number} [limitParks]
 * @property {string} [parkCause]
 */

/**
 * @typedef {{seat: string, sessionId: string, cwd: string, parkCause?: string,
 *   from?: string}} ResumeTarget
 */

/** @typedef {"control-damaged" | "explicit"} StopReason */

/** @typedef {{root: string, number: number, why: string}} Skip */

/** @typedef {{reason: string, detail: string}} Idle */

/**
 * @param {string} reason
 * @param {string} [detail]
 * @returns {Idle}
 */
const buildIdle = (reason, detail = "") => ({ reason, detail });

/** @param {Idle} idle */
const buildIdleText = ({ reason, detail }) => `${reason}${detail}`;

/**
 * @typedef {{stop: StopReason, detail: string}
 *   | {launches: Launch[], skipped: Skip[], idle: Idle | null,
 *   held: Skip[], resumes: HeldResume[],
 *   capHeld?: HeldResume[], planWait?: PlanWait, weighed?: true}} Decision
 */

/** @typedef {{resets: number|null}} PlanWait */

/** @param {LaunchRecord} r */
const actsRead = (r) =>
	r.acts === undefined || r.acts === UNREAD ? null : r.acts;

/**
 * @param {Record<string, number>} lastActAt
 * @param {string[]} roots
 */
const buildUnprovenIdle = (lastActAt, roots) =>
	buildIdle(
		UNPROVEN_CAP,
		` (${roots
			.map((root) => {
				const at = lastActAt[root];
				return `${path.basename(root)} ${
					at === undefined
						? "no act read"
						: `last act ${new Date(at).toISOString()}`
				}`;
			})
			.join("; ")})`,
	);

/** @param {{week: number|null, session: number|null}} s */
const hasRoom = (s) =>
	s.week !== null && s.session !== null && s.week < FULL && s.session < FULL;

/**
 * @template {{fits: number|null}} S
 * @param {S} s
 * @returns {s is S & {fits: number}}
 */
const isFitted = (s) => s.fits !== null && s.fits > 0;

/**
 * @template {{week: number|null, session: number|null, fits: number|null}} S
 * @param {S} s
 * @returns {s is S & {fits: number}}
 */
const fitsLaunch = (s) => hasRoom(s) && isFitted(s);

/** @param {SizedSeat} s */
const readsFull = (s) => s.weekFull || s.sessionFull || s.fits === 0;

/**
 * @template {{seat: string, weekResets: number|null}} S
 * @param {S[]} seats
 * @param {string|null} firstSeat
 * @returns {S[]}
 */
function orderPlanSeats(seats, firstSeat) {
	/** @param {S} s */
	const key = (s) => ({
		first: s.seat === firstSeat ? 0 : 1,
		resets: s.weekResets ?? Number.POSITIVE_INFINITY,
	});
	return seats
		.map((s, i) => ({ s, i, k: key(s) }))
		.sort(
			(a, b) => a.k.first - b.k.first || a.k.resets - b.k.resets || a.i - b.i,
		)
		.map(({ s }) => s);
}

/**
 * @template {SizedSeat} S
 * @param {S[]} seats
 * @param {string|null} typedSeat
 * @param {string} own
 * @param {Set<string>} barred
 * @returns {S|undefined}
 */
const pickParkedSeat = (seats, typedSeat, own, barred) =>
	orderPlanSeats(seats, typedSeat).find((s) =>
		s.seat === own ? !readsFull(s) : !barred.has(s.seat) && fitsLaunch(s),
	);

/**
 * @param {Pick<TickInput, "seats"|"overflow"|"launchSeat">} input
 * @returns {{seat: string, keyVar?: string, fits: number, reason: SeatReason}
 *   | {seat: null, fits: 0, allCut: boolean, wait: Idle|null}}
 */
function pickSeat({ seats, overflow = [], launchSeat = null }) {
	const plan = pickPlanSeat(orderPlanSeats(seats, launchSeat));
	if (plan.seat !== null)
		return {
			...plan,
			reason: plan.seat === launchSeat ? "chosen plan" : "soonest reset", // ruling:R8686-2
		};
	if (overflow.length === 0) return plan;
	if (!plan.allCut) {
		const open = seats
			.filter((s) => !s.weekFull)
			.map((s) => `${s.seat}${s.loggedOut ? " (logged out)" : ""}`);
		const shut = `; no overflow launch: ${open.join(", ")} not weekly-full`;
		return {
			...plan,
			wait: plan.wait && {
				...plan.wait,
				detail: `${plan.wait.detail}${shut}`,
			},
		};
	}
	const open = overflow.find(isFitted);
	if (open?.seat)
		return {
			...seatIdOf({ seat: open.seat, keyVar: open.keyVar }),
			fits: open.fits,
			reason: "overflow",
		};
	return {
		seat: null,
		fits: 0,
		allCut: overflow.every((o) => o.spentUntil !== null),
		wait: buildIdle(OVERFLOW_SPENT, `; overflow ${overflowHolds(overflow)}`),
	};
}

/**
 * @param {Pick<TickInput,
 *   "seats"|"overflow"|"launchSeat"|"billingStops"|"now"> &
 *   {ownSeat: string, since: number, left?: SeatLeft[]}} input
 */
function pickMoveSeat({
	seats,
	overflow,
	launchSeat,
	ownSeat,
	since,
	left = [],
	billingStops = [],
	now,
}) {
	const blockedAt = new Map([
		...left.map((x) => /** @type {const} */ ([x.seat, x.since])),
		[ownSeat, since],
	]);
	return pickLaunchSeat({
		seats: seats.map((s) =>
			s.readAt <= (blockedAt.get(s.seat) ?? Number.NEGATIVE_INFINITY)
				? { ...s, fits: 0 }
				: s,
		),
		overflow,
		launchSeat,
		billingStops: billingStops.filter((b) => b.seat !== ownSeat), // ruling:R8738-2
		now,
	});
}

/**
 * @param {BillingStop[]} stops
 * @param {number} now
 */
const billingBarredSeats = (stops, now) =>
	new Set(
		stops.filter((b) => now - b.since < BILLING_SKIP_MS).map((b) => b.seat),
	);

/**
 * @param {import("./refill-loop.js").LoopLaunch[]} launches
 * @returns {BillingStop[]}
 */
const billingStopsOf = (launches) =>
	launches.flatMap((l) =>
		l.block?.billing && l.keyVar === undefined && l.finishedAt === null
			? [
					{
						seat: l.seat,
						since: Math.max(l.block.since, l.resumes?.triedAt ?? 0),
					},
				]
			: [],
	);

/**
 * @param {SizedSeat[]} seats
 * @param {BillingStop[]} stops
 * @param {number} now
 * @returns {SizedSeat[]}
 */
function barBillingSeats(seats, stops, now) {
	const barred = billingBarredSeats(stops, now);
	return seats.map((s) => (barred.has(s.seat) ? { ...s, fits: 0 } : s));
}

/**
 * @param {Pick<TickInput,
 *   "seats"|"overflow"|"launchSeat"|"billingStops"|"now">} input
 */
const pickLaunchSeat = (input) =>
	pickSeat({
		...input,
		seats: barBillingSeats(input.seats, input.billingStops ?? [], input.now),
	});

/** @param {OverflowReading[]} overflow */
const overflowHolds = (overflow) => overflow.map(overflowHold).join(", ");

/**
 * @param {SizedSeat[]} seats
 * @returns {{seat: string, fits: number}
 *   | {seat: null, fits: 0, allCut: boolean, wait: Idle|null}}
 */
function pickPlanSeat(seats) {
	const fiveHour = [];
	const loggedOut = [];
	let cut = 0;
	let noRoom = 0;
	for (const s of seats) {
		if (fitsLaunch(s)) return { seat: s.seat, fits: s.fits };
		const hold = seatHold(s);
		if (hold === "cut") cut += 1;
		else if (hold === "fiveHour")
			fiveHour.push(
				`${s.seat} until its 5-hour reset ${s.sessionResets ?? "(unread)"}`,
			);
		else if (hold === "loggedOut") loggedOut.push(s.seat);
		else noRoom += 1;
	}
	return {
		seat: null,
		fits: 0,
		allCut: cut === seats.length,
		wait: buildPlanWait(noRoom, loggedOut, fiveHour),
	};
}

/**
 * @param {number} noRoom
 * @param {string[]} loggedOut
 * @param {string[]} fiveHour
 * @returns {Idle|null}
 */
function buildPlanWait(noRoom, loggedOut, fiveHour) {
	const fiveHourText = ` ${fiveHour.join(", ")}`;
	if (noRoom > 0 || loggedOut.length > 0)
		return buildIdle(
			NO_PLAN_ROOM,
			[
				...(loggedOut.length > 0
					? [`; ${LOGGED_OUT_SEATS} ${loggedOut.join(", ")}`]
					: []),
				...(fiveHour.length > 0 ? [`; ${FIVE_HOUR_FULL}${fiveHourText}`] : []),
			].join(""),
		);
	return fiveHour.length > 0 ? buildIdle(FIVE_HOUR_FULL, fiveHourText) : null;
}

/**
 * @param {OverflowReading} o
 */
const overflowHold = (o) => `${buildSeatLabel(o)} ${buildOverflowHoldText(o)}`;

/**
 * @param {OverflowReading} o
 */
function buildOverflowHoldText(o) {
	if (o.spentUntil !== null) return `exhausted until ${o.spentUntil}`;
	if (o.fits === 0) return "budget held by running sessions";
	return `budget unread (${o.why ?? "no reason given"})`;
}

/**
 * @typedef {"cut" | "loggedOut" | "fiveHour" | "unread" | "unsized" | "capped"}
 *   SeatHold
 */

/**
 * @param {SizedSeat} s
 * @returns {SeatHold}
 */
function seatHold(s) {
	if (s.weekFull) return "cut";
	if (s.loggedOut) return "loggedOut";
	if (s.sessionFull) return "fiveHour";
	if (s.week === null || s.session === null) return "unread";
	return s.fits === null ? "unsized" : "capped";
}

/**
 * @param {TickHold[]} holds
 * @param {number} now
 */
function buildProbeHoldDetail(holds, now) {
	/** @type {Map<string, TickHold>} */
	const byRoot = new Map();
	for (const h of holds)
		if (h.kind === "probe" && (h.raisedAt !== null || !byRoot.has(h.root)))
			byRoot.set(h.root, h);
	const parts = [...byRoot.values()].map(({ root, issue, raisedAt }) => {
		const filed = issue === null ? "no issue filed yet" : `#${issue}`;
		const age =
			raisedAt === null
				? "raised this tick"
				: `held ${buildAgeText(now - raisedAt)}`;
		return `${path.basename(root)} ${filed}, ${age}`;
	});
	return `: ${parts.join("; ")}`;
}

/** @param {{labels: string[]}} row */
const isParked = (row) => row.labels.includes(PARKED_LABEL);

/** @param {"normal"|"away" | undefined} mode */
const isParkRoutingMode = (mode) => mode === "normal";

/**
 * @param {{labels: string[], takes: string[], duetHeld?: boolean}} row
 * @param {"normal"|"away"} [mode]
 */
function buildSkipReason(row, mode) {
	if (!isParkRoutingMode(mode) && isParked(row)) return "parked";
	if (row.labels.includes(WAITING_LABEL)) return WAITING_LABEL;
	if (loneCommandOf(row.takes) === null)
		return `${TAKES_PREFIX}${row.takes.join("+") || "none"}`;
	if (row.duetHeld) return DUET_HELD;
	return null;
}

/**
 * @param {MergedRow} row
 * @param {Pick<TickInput, "retroBundles"|"mode"|"history">} input
 * @param {(n: number) => boolean} isTaken
 * @returns {{issues: number[], prompt: string} | {why: string}}
 */
function rowLaunch(row, { retroBundles, mode, history }, isTaken) {
	const why = buildSkipReason(row, mode);
	if (why) return { why };
	const bundle = retroBundles.find(
		(b) => b.root === row.root && b.issues.includes(row.number),
	);
	const issues = bundle ? bundle.issues : [row.number];
	const busy = issues.find(isTaken);
	if (busy !== undefined)
		return { why: `its retro bundle's #${busy} is running` };
	return {
		issues,
		prompt: bundle ? bundle.prompt : buildRowPrompt(row, history),
	};
}

/**
 * @param {MergedRow} row
 * @param {Pick<TickInput, "retroBundles"|"mode"|"seats"|"parkers"|"history"|
 *   "typedSeat"> & {barred: Set<string>}} input
 * @param {(n: number) => boolean} isTaken
 * @returns {{why: string} | {issues: number[], prompt: string,
 *   parkedRoute?: Launch["parkedRoute"]}}
 */
function routedLaunch(
	row,
	{ retroBundles, mode, parkers = [], history, ...walk },
	isTaken,
) {
	const next = rowLaunch(row, { retroBundles, mode, history }, isTaken);
	if ("why" in next || !isParked(row)) return next;
	const parked = routeParkedRow(row, parkers, walk);
	return "hold" in parked
		? { why: parked.hold }
		: { ...next, parkedRoute: parked };
}

const EXPLICIT_STOP_DETAIL = "stop was requested";

/**
 * @param {TickInput} input
 * @returns {Extract<Decision, {stop: StopReason}> | null}
 */
function requestedStopOf(input) {
	if (input.controlDamaged)
		return { stop: "control-damaged", detail: input.controlDamaged };
	if (input.stopRequested)
		return { stop: "explicit", detail: EXPLICIT_STOP_DETAIL };
	return null;
}

/**
 * @typedef {{seats: SizedSeat[], typedSeat?: string|null,
 *   barred: Set<string>}} SeatWalk
 */

// guess, workflow-core#3804
const LIMIT_PARK_CAP = 2;

/** @param {number} limitParks */
const buildLimitCapText = (limitParks) =>
	`${limitParks} limit-cap parks in a row with no model reply; it stays parked until you type in its session or take the label off`;

/**
 * @param {number|undefined} limitParks
 * @returns {limitParks is number}
 */
const isAtLimitCap = (limitParks) =>
	limitParks !== undefined && limitParks >= LIMIT_PARK_CAP;

/** @param {number|undefined} limitParks */
const buildLimitCapHoldWhy = (limitParks) =>
	isAtLimitCap(limitParks) ? `parked: ${buildLimitCapText(limitParks)}` : null;

/**
 * @param {ParkerReading} parker
 * @param {SeatWalk} walk
 * @returns {{resume: ResumeTarget} | {hold: string} | {afresh: string}}
 */
function routeParkedSession(parker, { seats, typedSeat, barred }) {
	const { job } = parker;
	if (!job)
		return { afresh: `its session ${parker.sessionId}'s marker names no job` };
	if (job.keyVar)
		return { afresh: `its session ran on overflow seat key=${job.keyVar}` };
	const seat = seats.find((s) => isSameSeat(job, s));
	if (!seat)
		return {
			afresh: `its session's seat ${job.seat} is not one the loop reads`,
		};
	const to = pickParkedSeat(seats, typedSeat ?? null, seat.seat, barred);
	if (!to) return { hold: `parked: its session's seat ${seat.seat} is full` };
	return {
		resume: {
			seat: to.seat,
			...(to.seat === seat.seat ? {} : { from: seat.seat }),
			sessionId: parker.sessionId,
			cwd: parker.resumeCwd,
			...(parker.parkCause ? { parkCause: parker.parkCause } : {}),
		},
	};
}

/**
 * @param {ParkerReading|undefined} parker
 * @param {SeatWalk} walk
 * @returns {{hold: string, atCap?: boolean} | NonNullable<Launch["parkedRoute"]>}
 */
function routeParked(parker, walk) {
	if (!parker) return { afresh: "no session that parked it is recorded" };
	const { limitParks } = parker;
	if (limitParks === undefined) return routeParkedSession(parker, walk);
	const capHold = buildLimitCapHoldWhy(limitParks);
	if (capHold !== null) return { hold: capHold, atCap: true };
	return { ...routeParkedSession(parker, walk), limitParks };
}

/**
 * @param {MergedRow} row
 * @param {ParkerReading[]} parkers
 * @param {SeatWalk} walk
 */
const routeParkedRow = (row, parkers, walk) =>
	routeParked(
		parkers.find((p) => p.root === row.root && p.number === row.number),
		walk,
	);

/**
 * @param {Pick<TickInput,
 *   "frontier"|"parkers"|"seats"|"typedSeat"|"billingStops"|"now">} input
 * @returns {Skip[]}
 */
const heldParked = ({
	frontier,
	parkers = [],
	seats,
	typedSeat,
	billingStops = [],
	now,
}) => {
	const walk = {
		seats,
		typedSeat,
		barred: billingBarredSeats(billingStops, now),
	};
	return frontier.filter(isParked).flatMap((row) => {
		const parked = routeParkedRow(row, parkers, walk);
		return "hold" in parked && !parked.atCap
			? [{ root: row.root, number: row.number, why: parked.hold }]
			: [];
	});
};

/** @param {MergedRow} row */
const parkedMs = (row) => Date.parse(row.parkedAt ?? "") || 0;

/**
 * @param {MergedRow[]} frontier
 * @param {"normal"|"away"} mode
 */
function splitParked(frontier, mode) {
	if (!isParkRoutingMode(mode)) return { parked: [], rest: frontier };
	const parked = frontier
		.filter(isParked)
		.sort((a, b) => parkedMs(a) - parkedMs(b));
	return { parked, rest: frontier.filter((r) => !isParked(r)) };
}

/**
 * @param {string} line
 * @param {string} why
 */
const buildResumeWaitLine = (line, why) =>
	`not resuming ${line}, for a later tick: ${why}`;

/**
 * @param {SizedSeat[]} seats
 * @param {string} seat
 * @returns {SizedSeat[]}
 */
const spendSeatFit = (seats, seat) =>
	seats.map((s) =>
		s.seat === seat && s.fits !== null ? { ...s, fits: s.fits - 1 } : s,
	);

/**
 * @param {HeldResume} r
 * @param {SizedSeat[]} seats
 * @param {string|null} typedSeat
 * @param {Set<string>} barred
 */
function resumeSeatOf(r, seats, typedSeat, barred) {
	const own = seats.find((s) => isSameSeat(r, s));
	if (!r.parked || !own) return own;
	const to = pickParkedSeat(seats, typedSeat, own.seat, barred);
	if (to) return to;
	const onlyBarred =
		readsFull(own) && pickParkedSeat(seats, typedSeat, own.seat, new Set());
	return onlyBarred ? { ...own, fits: 0 } : own;
}

/**
 * @param {TickInput} input
 * @param {number} slots
 * @param {import("./launch-room.js").LaunchRoom} room
 */
function takeResumes(input, slots, room) {
	const { resumable = [], seats } = input;
	/** @type {HeldResume[]} */
	const resumes = [];
	/** @type {HeldResume[]} */
	const capHeld = [];
	let seatsLeft = seats;
	const barred = billingBarredSeats(input.billingStops ?? [], input.now);
	for (const r of resumable.toSorted((a, b) => a.at - b.at)) {
		if (resumes.length >= slots) break;
		if (room.resumeLeft(r.root) <= 0) continue;
		const on = resumeSeatOf(r, seatsLeft, input.typedSeat ?? null, barred);
		if (on?.fits === 0) {
			capHeld.push(r);
			continue;
		}
		resumes.push(on && on.seat !== r.seat ? { ...r, to: on.seat } : r);
		room.spend(r.root);
		if (on) seatsLeft = spendSeatFit(seatsLeft, on.seat);
	}
	return { resumes, capHeld, seatsLeft };
}

/** @param {{parkedRoute?: Launch["parkedRoute"]}} next */
const resumeOf = ({ parkedRoute }) =>
	parkedRoute && "resume" in parkedRoute ? parkedRoute.resume : null;

/**
 * @param {TickInput} input
 * @param {{seat: string, keyVar?: string, reason: SeatReason}} on
 * @param {number} slots
 * @param {import("./launch-room.js").LaunchRoom} room
 */
function fill(input, { seat, keyVar, reason }, slots, room) {
	const {
		frontier,
		retroBundles,
		running,
		judgements = [],
		mode,
		seats,
		parkers,
		history,
		typedSeat,
		billingStops = [],
		now,
		untrusted = [],
	} = input;
	const barred = billingBarredSeats(billingStops, now);
	/** @param {string} on @param {string} root */
	const buildTrustHoldWhy = (on, root) =>
		untrusted.some((u) => u.seat === on && u.root === root)
			? buildUntrustedWhy({ seat: on, root })
			: null;
	/** @type {Launch[]} */
	const launches = [];
	/** @type {Skip[]} */
	const skipped = [];
	/** @param {string} root @param {number} n */
	const key = (root, n) => `${root}#${n}`;
	const taken = new Set(
		running.flatMap((r) => r.issues.map((n) => key(r.root, n))),
	);
	/**
	 * @param {string} root
	 * @param {number} number
	 */
	const buildHeldWhy = (root, number) =>
		room.heldWhy(root) ??
		(taken.has(key(root, number)) ? ALREADY_RUNNING : room.spentWhy(root));
	let seatsLeft = seats;
	/**
	 * @param {string} root @param {number[]} issues @param {string} prompt
	 * @param {LaunchMarkFlags & {parkedRoute?: Launch["parkedRoute"]}} kind
	 */
	const launch = (root, issues, prompt, kind) => {
		const { parkedRoute } = kind;
		const marks = marksOf(kind);
		for (const n of issues) taken.add(key(root, n));
		if (marks.repair) room.spendRepair(root);
		else room.spend(root);
		launches.push({
			root,
			issues,
			prompt,
			...seatIdOf({ seat, keyVar }),
			reason,
			...marks,
			...(parkedRoute ? { parkedRoute } : {}),
		});
	};
	/** @param {MergedRow} row @param {boolean} repair */
	const buildRowHeldWhy = (row, repair) => {
		if (!repair) return buildHeldWhy(row.root, row.number);
		return taken.has(key(row.root, row.number)) ? ALREADY_RUNNING : null;
	};
	/** @param {MergedRow} row */
	const nextOf = (row) => {
		const repair = isLandingRepair(row) && room.repairOpen(row.root);
		const why = buildRowHeldWhy(row, repair);
		if (why !== null) return { why };
		const next = routedLaunch(
			row,
			{
				retroBundles,
				mode,
				seats: seatsLeft,
				parkers,
				history,
				typedSeat,
				barred,
			},
			(n) => taken.has(key(row.root, n)),
		);
		if ("why" in next) return next;
		const hold =
			(repair ? null : room.trialWhy(row.root, next.prompt)) ??
			buildTrustHoldWhy(resumeOf(next)?.seat ?? seat, row.root);
		return hold === null ? { ...next, repair } : { why: hold };
	};
	/** @type {Map<string, number>} */
	const writtenBy = new Map();
	/** @param {MergedRow} row */
	const substrateOf = (row) => withoutStamps(row.writeSet ?? []);
	/** @param {string} root @param {string} p */
	const pathKey = (root, p) => `${root}\0${p}`;
	/** Why `row`, routed as `next`, would clash with a held file or a launch
	 * this tick, or null.
	 * @param {MergedRow} row
	 * @param {Exclude<ReturnType<typeof nextOf>, {why: string}>} next */
	const buildClashWhy = (row, next) => {
		const resumer = resumeOf(next)?.sessionId ?? null;
		const by = row.heldBy;
		const resumesHolder = by?.sessionId != null && by.sessionId === resumer;
		const [held] = by && !resumesHolder ? by.paths : [];
		if (held !== undefined)
			return `${CLASH_PREFIX}${held} held by ${by?.session}`;
		for (const p of substrateOf(row)) {
			const partner = writtenBy.get(pathKey(row.root, p));
			if (partner !== undefined)
				return `${CLASH_PREFIX}${p} with #${partner} launched this tick`;
		}
		return null;
	};
	/** @type {{row: MergedRow, why: string}[]} */
	const clashing = [];
	/** Launch `row` as `next` routes it, its substrate paths marked written.
	 * @param {MergedRow} row
	 * @param {Exclude<ReturnType<typeof nextOf>, {why: string}>} next */
	const launchRow = (row, next) => {
		const resume = resumeOf(next);
		if (resume) seatsLeft = spendSeatFit(seatsLeft, resume.seat);
		for (const p of substrateOf(row)) {
			const at = pathKey(row.root, p);
			if (!writtenBy.has(at)) writtenBy.set(at, row.number);
		}
		launch(row.root, next.issues, next.prompt, {
			parkedRoute: next.parkedRoute,
			releaseBump: row.labels.includes(RELEASE_BUMP_LABEL),
			repair: next.repair,
		});
	};
	/** @param {MergedRow} row @param {string} why */
	const skip = (row, why) =>
		skipped.push({ root: row.root, number: row.number, why });
	/** @param {MergedRow[]} rows */
	const walk = (rows) => {
		for (const row of rows) {
			if (launches.length >= slots) break;
			const next = nextOf(row);
			if ("why" in next) {
				skip(row, next.why);
				continue;
			}
			const clash = buildClashWhy(row, next);
			if (clash === null) launchRow(row, next);
			else clashing.push({ row, why: clash });
		}
	};
	const queued = new Set(judgements.map((j) => key(j.root, j.number)));
	const hasQueuedJudgement = (/** @type {MergedRow} */ r) =>
		queued.has(key(r.root, r.number));
	const { parked, rest } = splitParked(frontier, mode);
	walk(parked.filter((r) => !hasQueuedJudgement(r)));
	for (const j of judgements) {
		if (launches.length >= slots) break;
		const why =
			buildHeldWhy(j.root, j.number) ??
			room.trialWhy(j.root, j.prompt) ??
			buildTrustHoldWhy(seat, j.root);
		if (why === null) launch(j.root, [j.number], j.prompt, { gate: true });
		else skipped.push({ root: j.root, number: j.number, why });
	}
	walk([...parked.filter(hasQueuedJudgement), ...rest]);
	for (const { row, why } of clashing) {
		const next = launches.length < slots ? nextOf(row) : { why };
		if ("why" in next) skip(row, next.why);
		else launchRow(row, next);
	}
	return { launches, skipped };
}

/**
 * @param {Extract<Decision, {stop: StopReason}>} stop
 * @param {TickInput} input
 */
const buildStopDecision = (stop, input) => ({
	...stop,
	detail: buildStopDetail(stop.detail, input),
});

/**
 * @param {Idle} idle
 * @param {Skip[]} held
 * @param {HeldResume[]} resumes
 */
const buildIdleDecision = (idle, held, resumes) => ({
	launches: [],
	skipped: [],
	idle,
	held,
	resumes,
});

/** @param {Pause} pause */
const buildPauseIdle = ({ by, at }) =>
	buildIdle(PAUSED, ` ${by} at ${new Date(at).toISOString()}`);

/** @param {Pause} pause */
const buildPauseText = (pause) => buildIdleText(buildPauseIdle(pause));

/**
 * @param {boolean} paused
 * @param {string} source
 */
const buildPauseLogLine = (paused, source) =>
	`${paused ? "paused" : "resumed"} by ${source}`;

/**
 * @param {SeatReading[]} seats
 * @returns {PlanWait}
 */
function readPlanWait(seats) {
	const resets = seats.flatMap((s) => s.weekResets ?? []);
	return { resets: resets.length > 0 ? Math.min(...resets) : null };
}

/** @param {PlanWait} wait */
const buildPlanWaitIdle = ({ resets }) =>
	buildIdle(
		PLAN_RESETS,
		resets === null
			? ", its time unread"
			: ` at ${new Date(resets).toISOString()}`,
	);

/** @param {PlanWait} wait */
const buildPlanWaitText = (wait) => buildIdleText(buildPlanWaitIdle(wait));

/**
 * @param {TickInput} input
 * @param {Idle|null} wait
 * @param {Skip[]} held
 * @param {HeldResume[]} resumes
 */
function buildNoSeatIdle(input, wait, held, resumes) {
	if (wait && !input.seats.every((s) => s.weekFull))
		return buildIdleDecision(wait, held, resumes);
	const planWait = readPlanWait(input.seats);
	const idle = buildPlanWaitIdle(planWait);
	return {
		...buildIdleDecision(
			wait
				? { ...idle, detail: `${idle.detail}; ${buildIdleText(wait)}` }
				: idle,
			held,
			resumes,
		),
		planWait,
	};
}

/** @param {Pause} pause */
const buildPausedWaitText = (pause) =>
	`${buildPauseText(pause)}; launches nothing until \`set --resume\``;

const QUEUE_MOVING_WAITS = [
	NO_FREE_SLOT,
	RESUMES_TAKE_SLOTS,
	UNPROVEN_CAP,
	NOTHING_LAUNCHABLE,
];

/**
 * @param {Idle|null} idle
 * @returns {string|null}
 */
const buildLoopWait = (idle) =>
	idle === null ||
	QUEUE_MOVING_WAITS.includes(idle.reason) ||
	idle.reason === SHORTLIST_FAILED
		? null
		: buildIdleText(idle);

/**
 * @param {string} detail
 * @param {TickInput} input
 */
function buildStopDetail(detail, { limitHeldLines = [], resumable = [] }) {
	const left = [
		...(limitHeldLines.length > 0
			? [
					`left on a seat's limit, acted on only by the next start: ${limitHeldLines.join("; ")}`,
				]
			: []),
		...(resumable.length > 0
			? [
					`left with a resume due, acted on only by the next start: ${resumable.map((r) => r.line).join("; ")}`,
				]
			: []),
	];
	return [detail, ...left].join("; ");
}

/**
 * @param {TickInput} input
 * @returns {Decision}
 */
function decideTick(input) {
	const requested = requestedStopOf(input);
	if (requested) return buildStopDecision(requested, input);
	if (input.paused)
		return buildIdleDecision(buildPauseIdle(input.paused), [], []);
	if (input.launchHold)
		return buildIdleDecision(buildLaunchHoldIdle(input.launchHold), [], []);
	return decideUnpaused(input);
}

/**
 * @param {TickInput} input
 * @param {{free: number, spent: Idle, held: Skip[], resumes: HeldResume[],
 *   seatsLeft: SizedSeat[]}} taken
 * @param {import("./launch-room.js").LaunchRoom} room
 * @returns {Exclude<Decision, {stop: StopReason}>}
 */
function decideLaunches(
	input,
	{ free, spent, held, resumes, seatsLeft },
	room,
) {
	const launchSlots = free - resumes.length;
	if (launchSlots === 0) return buildIdleDecision(spent, held, resumes);
	const chargedInput = { ...input, seats: seatsLeft };
	const launchPick = pickLaunchSeat(chargedInput);
	if (launchPick.seat === null)
		return buildNoSeatIdle(
			input,
			launchPick.wait ??
				buildIdle(
					input.limitHeldLines?.length ? LIMIT_HELD_WAIT : RESUME_DUE_WAIT,
				),
			held,
			resumes,
		);
	const out = fill(
		chargedInput,
		launchPick,
		Math.min(launchPick.fits, launchSlots),
		room,
	);
	if (out.launches.length > 0)
		return { ...out, idle: null, held, resumes, weighed: true };
	return {
		...out,
		idle: buildUnlaunchedIdle(input, out.skipped),
		held,
		resumes,
		weighed: true,
	};
}

const CHECKOUT_SKIPS = [PROBE_HELD, BREAKER_OPEN, BREAKER_TRIAL, UNPROVEN_HELD];

/** @param {Decision} decision */
const isFrontierDependent = (decision) =>
	!("stop" in decision) && decision.weighed === true;

/**
 * @param {TickInput} input
 * @param {Skip[]} skipped
 * @returns {Idle}
 */
function buildUnlaunchedIdle(input, skipped) {
	const failed = input.failedShortlists ?? [];
	if (failed.length > 0)
		return buildIdle(
			SHORTLIST_FAILED,
			` ${failed
				.map((f) => `${path.basename(f.root)}: ${f.error}`)
				.join(`; ${SHORTLIST_FAILED} `)}`,
		);
	const holds = skipped.filter((s) => CHECKOUT_SKIPS.includes(s.why));
	if (holds.length === 0) {
		const untrusted = skipped.filter(isUntrustedSkip);
		if (untrusted.length > 0)
			return buildIdle(
				UNTRUSTED_HELD,
				`: ${[...new Set(untrusted.map((s) => path.basename(s.root)))].join(", ")}`,
			);
		return buildIdle(
			skipped.some((s) => s.why === DUET_HELD) ? DUET_HELD : NOTHING_LAUNCHABLE,
		);
	}
	if (holds.every((s) => s.why === PROBE_HELD))
		return buildIdle(
			PROBE_HOLD_WAIT,
			buildProbeHoldDetail(input.holds ?? [], input.now),
		);
	const byRoot = new Map(holds.map((s) => [s.root, s.why]));
	if (holds.every((s) => s.why === UNPROVEN_HELD))
		return buildUnprovenIdle(input.lastActAt, [...byRoot.keys()]);
	return buildIdle(
		CHECKOUTS_HELD,
		`: ${[...byRoot].map(([root, why]) => `${path.basename(root)} ${why}`).join("; ")}`,
	);
}

/**
 * @param {TickInput} input
 * @returns {Decision}
 */
function decideUnpaused(input) {
	const pick = pickSeat(input);
	if (
		pick.seat === null &&
		pick.allCut &&
		!input.limitHeldLines?.length &&
		!input.resumable?.length
	)
		return buildNoSeatIdle(input, null, heldParked(input), []);
	const held = heldParked(input);
	if (input.freeSlots === 0)
		return buildIdleDecision(buildIdle(NO_FREE_SLOT), held, []);
	const room = buildLaunchRoom(input);
	const free = input.freeSlots;
	const spent = buildIdle(RESUMES_TAKE_SLOTS);
	const { resumes, capHeld, seatsLeft } = takeResumes(input, free, room);
	return {
		...decideLaunches(input, { free, spent, held, resumes, seatsLeft }, room),
		capHeld,
	};
}

/** @param {{launchedAt: number, relaunchedAt?: number}} l */
const startedAt = (l) => Math.max(l.launchedAt, l.relaunchedAt ?? 0);

/**
 * @param {MergedRow[]} frontier
 * @param {(root: string) => import("./parked.js").ParkMarkerRead[]} readMarkers
 * @returns {ParkerReading[]}
 */
function readParkers(frontier, readMarkers) {
	/** @type {Map<string, import("./parked.js").ParkMarkerRead[]>} */
	const byRoot = new Map();
	const markersIn = (/** @type {string} */ root) => {
		const read = byRoot.get(root) ?? readMarkers(root);
		byRoot.set(root, read);
		return read;
	};
	return frontier.flatMap((row) => {
		if (!isParked(row)) return [];
		const marker = newestMarkerListing(markersIn(row.root), row.number);
		if (!marker) return [];
		const { job, sessionId, limitParks, cause } = marker;
		return [
			{
				root: row.root,
				number: row.number,
				sessionId,
				job,
				resumeCwd: job?.cwd ?? row.root,
				...(limitParks === undefined ? {} : { limitParks }),
				...(cause === undefined ? {} : { parkCause: cause }),
			},
		];
	});
}

module.exports = {
	CHECKOUTS_HELD,
	LAUNCH_HELD,
	readParkers,
	startedAt,
	EXPLICIT_STOP_DETAIL,
	PROBE_HOLD_WAIT,
	buildOverflowHoldText,
	buildResumeWaitLine,
	buildPauseText,
	buildPausedWaitText,
	buildPlanWaitText,
	buildLoopWait,
	buildIdleText,
	buildPauseLogLine,
	FIVE_HOUR_FULL,
	LIMIT_HELD_WAIT,
	NO_FREE_SLOT,
	NO_PLAN_ROOM,
	PAUSED,
	buildControlBarText,
	buildLaunchHoldText,
	isSessionHolder,
	isStopRequested,
	liveLaunchHold,
	isLaunchBarred,
	RESUME_DUE_WAIT,
	RESUMES_TAKE_SLOTS,
	SHORTLIST_FAILED,
	UNPROVEN_CAP,
	seatHold,
	FULL,
	buildLimitCapHoldWhy,
	isAtLimitCap,
	NOTHING_LAUNCHABLE,
	UNREAD,
	actsRead,
	buildLimitCapText,
	buildSkipReason,
	decideTick,
	isFrontierDependent,
	isClashSkip,
	isUntrustedSkip,
	DUET_HELD,
	UNTRUSTED_HELD,
	fitsLaunch,
	hasRoom,
	isFitted,
	billingBarredSeats,
	billingStopsOf,
	isParked,
	orderPlanSeats,
	pickMoveSeat,
	pickLaunchSeat,
	isParkRoutingMode,
};
