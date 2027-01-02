const path = require("node:path");
const { sizedPercent } = require("./allowance.js");
const { RESUME_CAP } = require("./block-act.js");
const { isLimitHeld, isResuming, iso } = require("./refill-block-core.js");
const {
	buildStepStatus,
	nextResumeAt,
	stepKindOf,
	UNSETTLED_STEP_KINDS,
} = require("./refill-blocks.js");
const { buildLimitText } = require("./refill-limits.js");
const {
	buildBasisLines,
	buildOverflowStartLines,
	buildStartLabel,
} = require("./overflow-notice.js");
const { isBudgetSpent } = require("./overflow-budget-core.js");
const { buildNotice, isNotice } = require("./refill-notice.js");
const {
	buildOverflowHoldText,
	buildPauseLogLine,
	buildPauseText,
	buildPausedWaitText,
	buildLaunchHoldText,
	liveLaunchHold,
	PAUSED,
	buildIdleText,
	hasRoom,
	orderPlanSeats,
	billingBarredSeats,
	fitsLaunch,
	pickLaunchSeat,
	seatHold,
	isClashSkip,
	isUntrustedSkip,
} = require("./refill-decide.js");
const {
	buildSeatText,
	buildSkipText,
	buildUntrustedTexts,
	controlInMode,
	controlWithoutOptedOut,
	scopeRoots,
	handedOffSince,
	launchSeatOf,
	launchesSince,
	recordedStop,
} = require("./refill-loop.js");
const {
	buildGoalLine,
	buildGoalStatus,
	isSameGoal,
	qualifyOpenRefs,
	qualifyRefs,
} = require("./refill-goal.js");
const {
	buildSeatLabel,
	buildSeatName,
	seatIdOf,
} = require("./refill-seats.js");
const { fromEnv } = require("./session-id.js");

// guess, workflow-core#2012
const STATUS_LAUNCHES = 10;
// guess, workflow-core#2561
const STATUS_SKIPS = 10;

/** @typedef {import("./refill-loop.js").Control} Control */
/** @typedef {import("./refill-loop.js").Scope} Scope */
/** @typedef {import("./refill-loop.js").LoopLaunch} LoopLaunch */
/** @typedef {import("./refill-state.js").LoopState} LoopState */

/** @param {string[]} roots */
const buildRepoNames = (roots) =>
	roots.map((r) => path.basename(r)).join(", ") || "none";

/** @typedef {import("./refill-notice.js").Notice} Notice */

const REWRITES_DAMAGED = "`start` rewrites it";
const RESTART_REMEDY = "run `start` once it is fixed";
const NOT_RUNNING = buildNotice(
	"not running",
	"this holds from its next start",
);

/**
 * @typedef {{form: import("./refill-goal.js").GoalForm, text: string,
 *   refs: import("./refill-goal.js").AskedRef[]}} GoalAsk
 * @typedef {{pause?: boolean, mode?: Scope["mode"], repos?: string[],
 *   tick?: string[], untick?: string[], goal?: GoalAsk|null,
 *   holdMinutes?: number|null, launchOn?: string,
 *   holder?: string|null}} SetAsk
 * @typedef {{running: boolean, now: number,
 *   readExclusionWhy: (root: string) => string|null,
 *   isOptedOut: (root: string) => boolean}} SetContext
 * @typedef {{write: Control|null, lines: string[]}} SetChange
 * @typedef {SetChange & {pauseSet: boolean|null}} FieldsChange
 * @typedef {{write: Control|null, control: Control,
 *   action: "running"|"start"|"stopped", lines: string[]}} StartPlan
 * @typedef {{refused: Notice, exitCode: number}} StartRefusal
 * @typedef {{pid: number|null, now: number, root: string, seats: string[],
 *   seatErrors: string[], stopped: LoopState["stopped"],
 *   unlessStopped: boolean,
 *   readExclusionWhy: SetContext["readExclusionWhy"],
 *   isOptedOut: SetContext["isOptedOut"]}} StartContext
 * @typedef {FieldsChange & {startFrom: Control|null, warning: Notice|null}} SetPlan
 */

const PANEL_SOURCE_ENV = "REFILL_SET_FROM_PANEL";

/**
 * @param {NodeJS.ProcessEnv} env
 * @returns {NodeJS.ProcessEnv}
 */
const withPanelSource = (env) => ({ ...env, [PANEL_SOURCE_ENV]: "1" });

/** @param {NodeJS.ProcessEnv} env */
const buildSetSource = (env) => {
	if (env[PANEL_SOURCE_ENV] === "1") return "the panel";
	const session = fromEnv(env);
	return session
		? `a command in session ${session}`
		: "a command outside any session";
};

/**
 * @param {SetPlan} plan
 * @param {NodeJS.ProcessEnv} env
 */
const buildSetPauseLogLine = ({ pauseSet }, env) =>
	pauseSet === null ? null : buildPauseLogLine(pauseSet, buildSetSource(env));

/** @param {SetAsk} ask */
const asksRepos = ({ repos, tick, untick }) => Boolean(repos || tick || untick);

/**
 * @param {import("./refill-loop.js").ControlRead} read
 * @param {SetAsk} ask
 * @param {SetContext} context
 * @returns {{refused: Notice}|SetPlan}
 */
function planSet({ control, damaged }, ask, context) {
	if (damaged !== null)
		return { refused: buildNotice(damaged, REWRITES_DAMAGED) };
	if (control === null)
		return {
			refused: buildNotice("the loop was never started", "run `start` first"),
		};
	const changed = changeFields(control, ask, context);
	if ("refused" in changed) return changed;
	const { running } = context;
	return {
		write: changed.write,
		lines: changed.lines,
		pauseSet: changed.pauseSet,
		warning: running || ask.pause === false ? null : NOT_RUNNING,
		startFrom: ask.pause === false && !running ? changed.write : null,
	};
}

/** @param {{refused?: Notice, warning?: Notice|null, lines?: string[]}} said */
const buildSetJson = (said) => ({
	refused: null,
	warning: null,
	lines: [],
	...said,
});

/**
 * @param {SetPlan} plan
 * @param {{error: string}|{lines: string[]}} started
 */
function buildSetPlanJson({ lines, warning }, started) {
	return "error" in started
		? buildSetJson({
				warning: buildNotice(`not started: ${started.error}`, RESTART_REMEDY),
				lines,
			})
		: buildSetJson({ warning, lines: [...lines, ...started.lines] });
}

/**
 * @param {Control} control
 * @param {SetAsk} ask
 * @param {SetContext} context
 * @returns {FieldsChange|{refused: Notice}}
 */
function changeFields(control, ask, context) {
	const { pause, mode, goal, holdMinutes, holder = null, launchOn } = ask;
	/** @type {boolean|null} */
	let pauseSet = null;
	/** @type {((c: Control) => SetChange|{refused: Notice})[]} */
	const steps = [
		...(pause === undefined
			? []
			: [
					(/** @type {Control} */ c) => {
						const change = buildPauseChange(c, pause, context);
						if (change.write && (pause || c.paused !== undefined))
							pauseSet = pause;
						return change;
					},
				]),
		...(mode === undefined
			? []
			: [(/** @type {Control} */ c) => buildModeChange(c, mode, context)]),
		...(launchOn === undefined
			? []
			: [(/** @type {Control} */ c) => buildLaunchSeatChange(c, launchOn)]),
		...(asksRepos(ask)
			? [(/** @type {Control} */ c) => buildReposChange(c, ask)]
			: []),
		...(goal === undefined
			? []
			: [(/** @type {Control} */ c) => buildGoalChange(c, goal, context)]),
		...(holdMinutes === undefined
			? []
			: [
					(/** @type {Control} */ c) =>
						buildLaunchHoldChange(
							c,
							{ minutes: holdMinutes, holder },
							context.now,
						),
				]),
		(/** @type {Control} */ c) => buildOptOutChange(c, context.isOptedOut),
	];
	let current = control;
	/** @type {Control|null} */
	let write = null;
	const lines = [];
	for (const step of steps) {
		const change = step(current);
		if ("refused" in change) return change;
		lines.push(...change.lines);
		if (change.write) {
			current = change.write;
			write = change.write;
		}
	}
	return { write, lines, pauseSet };
}

/**
 * @param {string} root
 * @param {string[]} seats
 * @param {number} now
 * @returns {Control}
 */
const buildFreshControl = (root, seats, now) => ({
	runFrom: now,
	stopRequested: false,
	seats,
	scope: { mode: "normal", repos: [root], goal: null },
});

/**
 * @param {Control} control
 * @param {number} now
 * @returns {Control}
 */
function withStopCleared(control, now) {
	const { stopRequestedAt: _cleared, ...rest } = control;
	return { ...rest, stopRequested: false, runFrom: now };
}

/**
 * @param {import("./refill-loop.js").ControlRead} read
 * @param {StartContext} context
 * @returns {StartRefusal|null}
 */
function buildStartRefusal({ control, damaged }, context) {
	const { pid, stopped, seatErrors, unlessStopped } = context;
	if (unlessStopped && damaged !== null)
		return { refused: buildNotice(damaged, REWRITES_DAMAGED), exitCode: 1 };
	if (unlessStopped && control === null && stopped !== null)
		return {
			refused: buildNotice(
				"the loop stopped and holds no stored settings",
				"`start` writes fresh ones",
			),
			exitCode: 1,
		};
	const writesSeats = control === null || (!unlessStopped && pid === null);
	return writesSeats && seatErrors.length > 0
		? {
				refused: buildNotice(
					`the seat file refuses\n${seatErrors.map((e) => `  ${e}`).join("\n")}`,
				),
				exitCode: 2,
			}
		: null;
}

/**
 * @param {Control|null} control
 * @param {StartContext} context
 * @returns {LoopState["stopped"]}
 */
function readStandingStop(control, { pid, stopped, unlessStopped }) {
	if (!unlessStopped || pid !== null) return null;
	const stop = recordedStop(control, stopped);
	return control?.stopRequested || stop?.reason === "explicit" ? stop : null;
}

/**
 * @param {import("./refill-loop.js").ControlRead} read
 * @param {SetAsk} ask
 * @param {StartContext} context
 * @returns {StartRefusal|StartPlan}
 */
function planStart(read, ask, context) {
	const { control, damaged } = read;
	const { pid, now, root, seats, unlessStopped, readExclusionWhy, isOptedOut } =
		context;
	const refusal = buildStartRefusal(read, context);
	if (refusal !== null) return refusal;
	const stored = control ?? buildFreshControl(root, seats, now);
	const changed = changeFields(stored, ask, {
		running: pid !== null,
		now,
		readExclusionWhy,
		isOptedOut,
	});
	if ("refused" in changed) return { ...changed, exitCode: 1 };
	const current = changed.write ?? stored;
	const write =
		!unlessStopped && (pid === null || current.stopRequested)
			? buildStopEnded(current, context)
			: (changed.write ?? (control === null ? stored : null));
	const stop = readStandingStop(control, context);
	return {
		write,
		control: write ?? current,
		action: startActionOf(stop, pid),
		lines: [
			...(damaged === null ? [] : [`${damaged}; fresh settings written`]),
			...buildStartHeadLines(stop, pid),
		],
	};
}

/**
 * @param {LoopState["stopped"]} stop
 * @param {number|null} pid
 * @returns {StartPlan["action"]}
 */
function startActionOf(stop, pid) {
	if (stop !== null) return "stopped";
	return pid === null ? "start" : "running";
}

/**
 * @param {LoopState["stopped"]} stop
 * @param {number|null} pid
 * @returns {string[]}
 */
function buildStartHeadLines(stop, pid) {
	if (stop !== null)
		return [
			`refill loop stopped at ${iso(stop.at)}: left stopped; \`start\` restarts it`,
		];
	return pid === null ? [] : [`refill loop running: pid ${pid}`];
}

/**
 * @param {Control} control
 * @param {StartContext} context
 * @returns {Control}
 */
function buildStopEnded(control, { pid, now, seats }) {
	const cleared = withStopCleared(control, now);
	return pid === null ? { ...cleared, seats } : cleared;
}

/**
 * @param {Control} control
 * @param {string} root
 * @returns {string[]}
 */
function buildUntickedLines({ scope }, root) {
	const name = path.basename(root);
	return scope.repos.some((r) => path.basename(r) === name)
		? []
		: [`${name} is unchecked on the panel: the loop does not serve it`];
}

/**
 * @param {Control} control
 * @param {boolean} pause
 * @param {SetContext} context
 * @returns {SetChange}
 */
function buildPauseChange(control, pause, { running, now }) {
	if (pause === (control.paused !== undefined) && (pause || running))
		return {
			write: null,
			lines: [
				`unchanged: ${control.paused ? buildPauseText(control.paused) : "not paused"}`,
			],
		};
	if (pause) {
		const paused = { by: "founder", at: now };
		return { write: { ...control, paused }, lines: [buildPauseText(paused)] };
	}
	return buildResume(control, running, now);
}

/**
 * @param {Control} control
 * @param {boolean} running
 * @param {number} now
 * @returns {SetChange}
 */
function buildResume(control, running, now) {
	const { paused, stopRequestedAt, ...rest } = control;
	return {
		write: {
			...rest,
			...(paused === undefined
				? {}
				: { lastPause: { at: paused.at, until: now } }),
			...(running && stopRequestedAt !== undefined ? { stopRequestedAt } : {}),
			stopRequested: running && control.stopRequested,
			...(running ? {} : { runFrom: now }),
		},
		lines: ["not paused"],
	};
}

/**
 * @param {Control} control
 * @param {{minutes: number|null, holder: string|null}} ask
 * @param {number} now
 * @returns {SetChange}
 */
function buildLaunchHoldChange(control, { minutes, holder }, now) {
	const { launchHold: held, ...rest } = control;
	if (minutes !== null) {
		const launchHold = { holder, until: now + minutes * 60_000 };
		return {
			write: { ...rest, launchHold },
			lines: [buildLaunchHoldText(launchHold)],
		};
	}
	if (held === undefined)
		return { write: null, lines: ["unchanged: no launch hold"] };
	const live = liveLaunchHold(held, now);
	return live &&
		live.holder !== null &&
		holder !== null &&
		live.holder !== holder
		? {
				write: null,
				lines: [
					`unchanged: another session's hold: ${buildLaunchHoldText(live)}`,
				],
			}
		: { write: rest, lines: ["launch hold released"] };
}

/**
 * @param {Control} control
 * @param {string} launchOn
 * @returns {SetChange|{refused: Notice}}
 */
function buildLaunchSeatChange(control, launchOn) {
	const seat = control.seats.find(
		(s) => s === launchOn || buildSeatName(s) === launchOn,
	);
	if (seat === undefined)
		return {
			refused: buildNotice(
				`${launchOn} is not a plan the loop launches on`,
				`it takes ${control.seats.map((s) => buildSeatName(s)).join(" or ")}`,
			),
		};
	const name = buildSeatName(seat);
	return control.launchSeat === seat
		? { write: null, lines: [`unchanged: launch on ${name}`] }
		: {
				write: { ...control, launchSeat: seat },
				lines: [`launch on: ${name}`],
			};
}

/**
 * @param {Control} control
 * @param {Scope["mode"]} mode
 * @param {SetContext} context
 * @returns {SetChange}
 */
function buildModeChange(control, mode, { now }) {
	if (control.scope.mode !== mode)
		return {
			write: controlInMode(control, mode, now),
			lines: [`mode:      ${mode}`],
		};
	return { write: null, lines: [`unchanged: mode ${mode}`] };
}

/**
 * @param {Control} control
 * @param {SetAsk} ask
 * @returns {string[]}
 */
const tickedAfter = ({ scope }, { repos, tick = [], untick = [] }) =>
	[...new Set([...(repos ?? scope.repos), ...tick])].filter(
		(r) => !untick.includes(r),
	);

/**
 * @param {Control|null} control
 * @param {SetAsk} ask
 * @param {{readIssue: (ref: import("./refill-goal.js").GoalRef) => import("./refill-goal.js").IssueRead,
 *   readExclusionWhy: (root: string) => string|null}} io
 * @returns {SetAsk|Notice}
 */
function checkGoalAsk(control, ask, { readIssue, readExclusionWhy }) {
	if (!ask.goal || control === null) return ask;
	const repos = tickedAfter(control, ask);
	const refs = qualifyOpenRefs(
		ask.goal.refs,
		scopeRoots({ ...control.scope, repos }, readExclusionWhy),
		readIssue,
	);
	return isNotice(refs) ? refs : { ...ask, goal: { ...ask.goal, refs } };
}

/**
 * @param {Control} control
 * @param {SetAsk} ask
 * @returns {SetChange}
 */
function buildReposChange(control, ask) {
	const before = control.scope.repos;
	const after = tickedAfter(control, ask);
	if (after.join("\0") === before.join("\0"))
		return {
			write: null,
			lines: [`unchanged: repos ${buildRepoNames(before)}`],
		};
	return {
		write: { ...control, scope: { ...control.scope, repos: after } },
		lines: [`repos:     ${buildRepoNames(after)}`],
	};
}

/**
 * @param {Control} control
 * @param {SetContext["isOptedOut"]} isOptedOut
 * @returns {SetChange}
 */
function buildOptOutChange(control, isOptedOut) {
	const change = controlWithoutOptedOut(control, isOptedOut);
	if (change === null) return { write: null, lines: [] };
	return {
		write: change.control,
		lines: [`unticked:  ${buildRepoNames(change.dropped)} (opted out)`],
	};
}

/**
 * @param {Control} control
 * @param {GoalAsk|null} asked
 * @param {SetContext} context
 * @returns {SetChange|{refused: Notice}}
 */
function buildGoalChange(control, asked, { now, readExclusionWhy }) {
	const before = control.scope.goal;
	/** @param {import("./refill-goal.js").Goal|null} after */
	const changed = (after) => ({
		write: { ...control, scope: { ...control.scope, goal: after } },
		lines: [buildGoalLine(after)],
	});
	if (asked === null)
		return before === null
			? { write: null, lines: ["unchanged: goal none"] }
			: changed(null);
	const refs = qualifyRefs(
		asked.refs,
		scopeRoots(control.scope, readExclusionWhy),
	);
	if (isNotice(refs)) return { refused: refs };
	const goal = { form: asked.form, text: asked.text, refs };
	return isSameGoal(before, goal)
		? { write: null, lines: [`unchanged: ${buildGoalLine(before)}`] }
		: changed({ ...goal, setAt: now });
}

/**
 * @typedef {import("./refill-decide.js").SizedSeat} SizedSeat
 * @typedef {SizedSeat & {fresh: boolean}} ForeseenSeat
 * @typedef {{week: number, session: number}} Ceilings
 * @typedef {{bar: "week"|"5h", percent: number, ceiling: number}} FailingLimit
 * @typedef {object} SeatsView
 * @property {{seat: string, loggedOut: boolean, week: number|null,
 *   weekFull: boolean,
 *   weekResets: string|null,
 *   weekRead: {percent: number|null, at: string|null, rolled?: boolean},
 *   session: number|null, readAt: string, fresh: boolean}[]} readings
 * @property {{seat: string, keyVar?: string,
 *   reason: import("./refill-decide.js").SeatReason}|null} next
 * @property {string|null} wait
 * @property {{seat: string|null, keyVar?: string, limits: FailingLimit[],
 *   hold: string|null}[]} passedOver
 * @property {string|null} callerSeat
 */

/**
 * @param {import("./allowance.js").Bar} bar
 * @param {number} now
 */
function asReadPercent(bar, now) {
	const sized = sizedPercent(bar);
	if (sized !== null) return sized;
	return Date.parse(bar.resetsAt ?? "") > now ? bar.percent : null;
}

/**
 * @param {{week: number|null, session: number|null}} s
 * @param {Ceilings} ceilings
 * @returns {FailingLimit[]}
 */
function failingLimits(s, ceilings) {
	/** @type {[FailingLimit["bar"], number|null, number][]} */
	const bars = [
		["week", s.week, ceilings.week],
		["5h", s.session, ceilings.session],
	];
	return bars.flatMap(([bar, percent, ceiling]) =>
		percent !== null && percent >= ceiling ? [{ bar, percent, ceiling }] : [],
	);
}

/**
 * @param {{reading: import("./refill-decide.js").SeatReading,
 *   bars: {session: import("./allowance.js").Bar,
 *     weekly_all: import("./allowance.js").Bar},
 *   sizeCap: () => number|null, ceilings: Ceilings,
 *   now: number}} input
 * @returns {ForeseenSeat}
 */
function foreseeSeat({ reading, bars, sizeCap, ceilings, now }) {
	const fresh = reading.week !== null && reading.session !== null;
	if (reading.loggedOut) return { ...reading, fits: 0, fresh };
	if (fresh)
		return {
			...reading,
			fits: hasRoom(reading) ? sizeCap() : null,
			fresh,
		};
	const week = asReadPercent(bars.weekly_all, now);
	const session = asReadPercent(bars.session, now);
	const read = week !== null && session !== null;
	const fits = read
		? Number(failingLimits({ week, session }, ceilings).length === 0)
		: null;
	return { ...reading, week, session, fits, fresh };
}

/** @type {Record<import("./refill-decide.js").SeatHold, string>} */
const HOLD_TEXT = {
	cut: "week full",
	loggedOut: "logged out",
	fiveHour: "5-hour full",
	unread: "unread",
	unsized: "cap unsized",
	capped: "cap fits no launch",
};

/**
 * @param {{seats: ForeseenSeat[],
 *   overflow: import("./refill-decide.js").OverflowReading[],
 *   launchSeat: string|null, ceilings: Ceilings,
 *   callerSeat?: string,
 *   billingStops: import("./refill-decide.js").BillingStop[],
 *   now: number}} input
 * @returns {SeatsView}
 */
function buildSeatsView({
	seats,
	overflow,
	launchSeat,
	ceilings,
	callerSeat,
	billingStops,
	now,
}) {
	const pick = pickLaunchSeat({
		seats,
		overflow,
		launchSeat,
		billingStops,
		now,
	});
	const barred = billingBarredSeats(billingStops, now);
	/** @param {ForeseenSeat} s */
	const holdOf = (s) =>
		barred.has(s.seat) && fitsLaunch(s)
			? "billing stop"
			: HOLD_TEXT[seatHold(s)];
	const walk = orderPlanSeats(seats, launchSeat);
	const overflowPick = pick.seat !== null && pick.reason === "overflow";
	const planPick = overflowPick ? null : pick.seat;
	const taken = walk.findIndex((s) => s.seat === planPick);
	const reached = taken === -1 ? walk.length : taken;
	const overflowTaken = overflowPick
		? overflow.findIndex((o) => o.keyVar === pick.keyVar)
		: -1;
	const overflowReached = seats.every((s) => s.weekFull)
		? overflow.slice(0, overflowTaken === -1 ? overflow.length : overflowTaken)
		: [];
	const wait =
		pick.seat === null
			? [...seats, ...overflow].reduce(
					(text, { seat }) =>
						seat === null ? text : text.replaceAll(seat, buildSeatName(seat)),
					pick.wait ? buildIdleText(pick.wait) : "every seat is spent",
				)
			: null;
	return {
		readings: walk.map((s) => ({
			seat: buildSeatName(s.seat),
			loggedOut: s.loggedOut === true,
			week: s.week,
			weekFull: s.weekFull,
			weekResets: s.weekResets === null ? null : iso(s.weekResets),
			weekRead: {
				percent: s.weekRead.percent,
				at: s.weekRead.atMs === null ? null : iso(s.weekRead.atMs),
				rolled: s.weekRead.rolled,
			},
			session: s.session,
			readAt: iso(s.readAt),
			fresh: s.fresh,
		})),
		next:
			pick.seat === null
				? null
				: {
						...seatIdOf({
							seat: buildSeatName(pick.seat),
							keyVar: pick.keyVar,
						}),
						reason: pick.reason,
					},
		wait,
		passedOver: [
			...walk.flatMap((s, i) => {
				if (s.seat === planPick) return [];
				const limits = failingLimits(s, ceilings);
				const hold = i < reached && limits.length === 0 ? holdOf(s) : null;
				return limits.length > 0 || hold !== null
					? [{ seat: buildSeatName(s.seat), limits, hold }]
					: [];
			}),
			...overflowReached.map((o) => ({
				seat: o.seat === null ? null : buildSeatName(o.seat),
				...(o.keyVar ? { keyVar: o.keyVar } : {}),
				limits: [],
				hold: buildOverflowHoldText(o),
			})),
		],
		callerSeat: callerSeat === undefined ? null : buildSeatName(callerSeat),
	};
}

/**
 * @param {SeatsView} view
 * @param {number} now
 */
function buildSeatsLine(view, now) {
	/** @param {number|null} p */
	const percent = (p) => (p === null ? "unread" : `${p}%`);
	const readings = view.readings.map((r) => {
		const minutes = Math.round((now - Date.parse(r.readAt)) / 60_000);
		const dated = !r.fresh && (r.week !== null || r.session !== null);
		const age = dated ? ` (read ${minutes}m ago)` : "";
		return `${r.seat} week ${percent(r.week)} 5h ${percent(r.session)}${age}`;
	});
	return [
		`seats:     ${readings.join(", ") || "none"}`,
		view.next
			? `next ${buildSeatLabel(view.next)} (${view.next.reason})`
			: `next none (${view.wait})`,
		...view.passedOver.map(({ limits, hold, ...seat }) => {
			const failing = limits.map(
				(l) => `${l.bar} ${l.percent}% ≥ ${l.ceiling}%`,
			);
			return `passed over ${buildSeatLabel(seat)} ${[...failing, ...(hold ? [hold] : [])].join(", ")}`;
		}),
		...(view.callerSeat
			? [`/pick-next's launches ${view.callerSeat} (its caller's seat)`]
			: []),
	].join("; ");
}

/**
 * @param {Control} control
 * @param {{served: string[], running: boolean, seatsLine: string, now: number,
 *   goalProgress?: import("./refill-goal.js").GoalProgress|null}} opts
 */
function buildScopeLines(
	control,
	{ served, running, seatsLine, now, goalProgress = null },
) {
	const { scope } = control;
	const launchHold = liveLaunchHold(control.launchHold, now);
	const launchSeat = launchSeatOf(control);
	return [
		...(control.paused ? [buildPausedWaitText(control.paused)] : []),
		...(launchHold ? [buildLaunchHoldText(launchHold)] : []),
		...(launchSeat ? [`launch on: ${buildSeatName(launchSeat)}`] : []),
		`mode:      ${scope.mode}`,
		`repos:     ${buildRepoNames(served)}`,
		buildGoalLine(scope.goal, goalProgress),
		...(running && control.stopRequested
			? ["stops:     at its next tick, on request"]
			: []),
		seatsLine,
	];
}

/**
 * @typedef {"park-stopped"|"handed-off"|"hand-off-owed"|"finished"
 *   |"resuming"|string|"limit-held"|"resumed-idle"
 *   |"parked"|"running"} LaunchKind
 * @param {LoopLaunch} l
 * @returns {LaunchKind}
 */
function launchKindOf(l) {
	if (l.parkStopped !== undefined) return "park-stopped";
	if (l.handedOff !== undefined) return "handed-off";
	if (l.handOffTries !== undefined) return "hand-off-owed";
	if (l.finishedAt !== null) return "finished";
	if (isResuming(l)) return "resuming";
	if (l.stepResume) return stepKindOf(l.stepResume);
	if (isLimitHeld(l)) return "limit-held";
	if (l.idleSince !== undefined) return "resumed-idle";
	return l.parked ? "parked" : "running";
}

const UNSETTLED = new Set([
	"park-stopped",
	"hand-off-owed",
	"resuming",
	...UNSETTLED_STEP_KINDS,
	"limit-held",
	"resumed-idle",
	"parked",
]);

/** @param {LoopLaunch} l */
function launchStateOf(l) {
	const kind = launchKindOf(l);
	if (l.stepResume && kind === stepKindOf(l.stepResume))
		return buildStepStatus(l.stepResume);
	switch (kind) {
		case "park-stopped":
			return "parked, stopped";
		case "handed-off":
			return "handed off: stopped idle after its host's restart";
		case "hand-off-owed":
			return `stopped idle after its host's restart, its hand-off failed ${l.handOffTries} times`;
		case "finished":
			return "finished";
		case "resuming": {
			const blocked =
				/** @type {LoopLaunch & {block: import("./block-act.js").Block}} */ (l);
			const next =
				l.resumes?.attachAt === undefined
					? `next at ${iso(nextResumeAt(blocked))}`
					: "its typed resume being checked";
			return `resuming after an API error, ${l.resumes?.tries ?? 0} of ${RESUME_CAP} tries, ${next}`;
		}
		case "limit-held": {
			const held = /** @type {import("./refill-limits.js").LimitHeld} */ (
				l.limitHeld
			);
			return held.resumedAt === undefined
				? `stopped since ${iso(held.at)} on its ${buildLimitText(held.limit)}, resumed once its seat reads under the cut`
				: `resumed at ${iso(held.resumedAt)} after its ${buildLimitText(held.limit)}, not yet seen live`;
		}
		case "resumed-idle": {
			const r = l.idleResumes;
			return `resumed-idle since ${iso(/** @type {number} */ (l.idleSince))}, ${r ? `resumed ${r.tries} times, last at ${iso(r.triedAt)}` : "not yet resumed"}`;
		}
		case "parked":
			return "parked";
		default:
			return "running";
	}
}

/**
 * @param {Control} control
 * @param {LoopState} state
 */
function shownLaunches(control, state) {
	const shown = state.launches.filter(
		(l) => l.launchedAt >= control.runFrom || l.finishedAt === null,
	);
	const listed = shown.filter(
		(l, i) =>
			i >= shown.length - STATUS_LAUNCHES || UNSETTLED.has(launchKindOf(l)),
	);
	return { shown, listed };
}

/**
 * @param {Control} control
 * @param {LoopState} state
 * @param {{served: string[], running: boolean, seatsLine: string, now: number,
 *   goalProgress: LoopState["goalProgress"]}} opts
 */
function buildControlLines(control, state, opts) {
	const lines = buildScopeLines(control, opts);
	const since = launchesSince(state, control.runFrom);
	const { shown, listed } = shownLaunches(control, state);
	const kinds = shown.map(launchKindOf);
	const running = kinds.filter(
		(k) => k === "running" || k === "resumed-idle",
	).length;
	const parked = kinds.filter(
		(k) => k === "park-stopped" || k === "parked",
	).length;
	lines.push(
		`launches:  ${since} since ${iso(control.runFrom)}, ${running} running, ${parked} parked`,
	);
	for (const l of listed) {
		const at = launchStateOf(l);
		const session = l.sessionId ? `  session ${l.sessionId}` : "";
		lines.push(
			`  ${iso(l.launchedAt)}  ${path.basename(l.root)}  ${l.prompt}  ${at}  ${buildSeatText(l)}${session}`,
		);
	}
	return lines;
}

/** @param {NonNullable<LoopState["lastTick"]>} t */
function buildLastTickLines(t) {
	const all = t.skipped ?? [];
	const listed = all.filter((s) => !isUntrustedSkip(s));
	const skipped = [
		...listed.filter(isClashSkip),
		...listed.filter((s) => !isClashSkip(s)),
	];
	return [
		`last tick: ${iso(t.at)}  ${t.summary}`,
		...buildUntrustedTexts(all).map((line) => `  ${line}`),
		...skipped
			.slice(0, STATUS_SKIPS)
			.map((s) => `  skipped ${buildSkipText(s)}`),
		...(skipped.length > STATUS_SKIPS
			? [`  … and ${skipped.length - STATUS_SKIPS} more skipped`]
			: []),
	];
}

/**
 * @param {Control|null} control
 * @param {LoopState} state
 * @param {number|null} pid
 */
function readEnding(control, state, pid) {
	if (pid !== null) return { stop: null, crashed: false };
	const stop = recordedStop(control, state.stopped);
	return {
		stop,
		crashed: control !== null && stop === null && Boolean(state.heldAt),
	};
}

/**
 * @param {{control: Control|null, state: LoopState, pid: number|null,
 *   served: string[], seats: SeatsView, now: number,
 *   codeSha?: string|null}} input
 * @returns {string[]}
 */
function buildStatusLines({
	control,
	state,
	pid,
	served,
	seats,
	now,
	codeSha = null,
}) {
	const { stop, crashed } = readEnding(control, state, pid);
	return [
		pid === null
			? "refill loop: not running"
			: `refill loop: running, pid ${pid}`,
		...(crashed
			? ["died:      with no stop recorded since its last start"]
			: []),
		...(pid !== null && codeSha ? [`code:      ${codeSha}`] : []),
		...(control
			? buildControlLines(control, state, {
					served,
					running: pid !== null,
					seatsLine: buildSeatsLine(seats, now),
					now,
					goalProgress: state.goalProgress,
				})
			: ["never started on this machine"]),
		...(state.lastTick ? buildLastTickLines(state.lastTick) : []),
		...(stop
			? [`last stop: ${iso(stop.at)}  ${stop.reason} — ${stop.detail}`]
			: []),
	];
}

/**
 * @param {{planSeats: import("./overflow-notice.js").PlanSeatBasis[],
 *   filePlanSeats: string[], omitted: string[],
 *   start: import("./overflow-notice.js").OverflowStart|null,
 *   now: number}} input
 * @returns {string[]}
 */
function buildOverflowBasisLines({
	planSeats,
	filePlanSeats,
	omitted,
	start,
	now,
}) {
	const used = planSeats.map((b) => b.seat);
	/** @param {string[]} seats */
	const names = (seats) => seats.map((s) => buildSeatName(s)).join(", ");
	const unread = filePlanSeats.filter((s) => !used.includes(s));
	const dropped = used.filter((s) => !filePlanSeats.includes(s));
	return [
		"overflow rests on these plan seats:",
		...buildBasisLines(planSeats, omitted, { at: now, ageSuffix: "ago" }).map(
			(l) => `  ${l}`,
		),
		...(unread.length > 0
			? [
					`  in the seat file, unread until a plain start restarts the loop: ${names(unread)}`,
				]
			: []),
		...(dropped.length > 0
			? [
					`  read since the last start, gone from the seat file: ${names(dropped)}`,
				]
			: []),
		...(start
			? [
					`last overflow start: ${iso(start.at)} on ${buildStartLabel(start)}`,
					...buildOverflowStartLines(start).map((l) => `  ${l}`),
				]
			: []),
	];
}

/**
 * @param {import("./refill-seats.js").OverflowSeat} overflowSeat
 * @param {import("./overflow-budget.js").SeatBudget|{why: string}} budget
 */
function buildOverflowStatus({ dir, keyVar }, budget) {
	const seat = buildSeatName(dir);
	if ("why" in budget) return { seat, keyVar, why: budget.why };
	return {
		seat,
		keyVar,
		spentUsd: budget.settledUsd,
		creditUsd: budget.creditUsd,
		grantUsd: budget.grantUsd,
		creditReadAt: budget.readAt,
		creditsExpired: budget.creditsExpired,
		creditReadFailure: budget.readFailure,
		creditReadTriedAt: budget.lastAttemptAt,
		headroomUsd: budget.headroomUsd,
		exhausted: budget.exhausted,
		noLaunchLeft: isBudgetSpent(budget),
		running: budget.running,
		runningReadAt: budget.runningReadAt,
	};
}

/**
 * @param {{control: Control|null, state: LoopState, pid: number|null,
 *   seats: SeatsView, codeSha: string|null,
 *   candidates: {root: string, disabled: string|null}[],
 *   burnMode: ReturnType<typeof import("./burn-mode.js").readBurnState>,
 *   overflow: (ReturnType<typeof buildOverflowStatus>|{seat: null, why: string})[],
 *   concurrency: import("./seat-aliases.js").ConcurrencyView,
 *   now: number}} input
 */
function buildStatusJson({
	control,
	state,
	pid,
	seats,
	codeSha,
	candidates,
	burnMode,
	overflow,
	concurrency,
	now,
}) {
	const { lastTick } = state;
	return {
		running: pid !== null,
		pid,
		codeSha,
		stopRequested: control?.stopRequested ?? false,
		...readEnding(control, state, pid),
		paused: control?.paused ?? null,
		launchHold: liveLaunchHold(control?.launchHold, now) ?? null,
		lastTick: lastTick && {
			at: lastTick.at,
			summary: lastTick.summary,
			idle: lastTick.idle ?? null,
			paused: lastTick.idle?.reason === PAUSED,
			planWait: lastTick.planWait ?? null,
		},
		concurrency,
		mode: control?.scope.mode ?? null,
		goal: buildGoalStatus(control?.scope.goal ?? null, state.goalProgress),
		awaySince: control?.away?.since ?? null,
		handedOffSinceAway: control?.away
			? handedOffSince(state, control.away.since)
			: 0,
		repos: candidates.map(({ root, disabled }) => ({
			name: path.basename(root),
			root,
			ticked: control?.scope.repos.includes(root) ?? false,
			disabled,
		})),
		seats,
		overflow,
		burnMode,
		launches: control
			? shownLaunches(control, state).listed.map((l) => ({
					launchedAt: iso(l.launchedAt),
					root: l.root,
					prompt: l.prompt,
					state: launchStateOf(l),
					seat: buildSeatName(l.seat),
					reason: l.reason ?? null,
					sessionId: l.sessionId ?? null,
				}))
			: [],
	};
}

module.exports = {
	checkGoalAsk,
	buildOverflowBasisLines,
	buildOverflowStatus,
	buildScopeLines,
	buildSeatsLine,
	buildSeatsView,
	buildStatusJson,
	buildStatusLines,
	foreseeSeat,
	planStart,
	buildFreshControl,
	buildUntickedLines,
	planSet,
	buildSetPauseLogLine,
	buildSetSource,
	withPanelSource,
	buildSetJson,
	buildSetPlanJson,
};
