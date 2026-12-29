const { caught, orFallback } = require("./caught.js");
const { localDate } = require("./local-date.js");
const { ESC } = require("./refill-panel-input.js");
const { buildControlImage } = require("./refill-panel-sixel.js");
const { describeAge } = require("./age-text.js");
const {
	CHECKOUTS_HELD,
	FIVE_HOUR_FULL,
	LAUNCH_HELD,
	LIMIT_HELD_WAIT,
	NO_FREE_SLOT,
	NO_PLAN_ROOM,
	NOTHING_LAUNCHABLE,
	PROBE_HOLD_WAIT,
	DUET_HELD,
	UNTRUSTED_HELD,
	RESUME_DUE_WAIT,
	RESUMES_TAKE_SLOTS,
	SHORTLIST_FAILED,
	UNPROVEN_CAP,
} = require("./refill-decide.js");
const { buildProgressText, parseGoalForm } = require("./refill-goal.js");
const { buildSeatLabel, buildSeatName } = require("./refill-seats.js");
const {
	buildNotice,
	buildNoticeText,
	isNotice,
} = require("./refill-notice.js");
const { asObject } = require("./json-shape.mts");

// guess, #2525
const TOP_ROW = 2;
const LEFT_COLUMN = 3;
// guess, #3948
const WHEEL_ROWS = 3;
const MORE_ABOVE_MARK = "↑ more";
const MORE_BELOW_MARK = "↓ more";

// guess, #3873
const POLL_MS = 3000;

// guess, #3879
const NOTE_SHOW_MS = 10_000;

// guess, #3875
const RESUME_SHOW_MS = 30_000;

const AWAY_OFF_WORD = "normal";

const NO_CONTROL_TEXT = "No loop settings to change: run `start`";

const SYNC_ON = `${ESC}[?2026h`;
const SYNC_OFF = `${ESC}[?2026l`;

const GOAL_CAPTION = ["Click to change it", "Enter to save · Esc to cancel"];
const KEY_HINT = ["↑↓ move · space change · Esc leave"];
const POINTER_MARK = "❯";

/** @type {Map<string, string>} */
const WAITING_WORDS = new Map([
	[NO_PLAN_ROOM, "No plan room"],
	[FIVE_HOUR_FULL, "5-hour limit full"],
	[NOTHING_LAUNCHABLE, "No ticket ready"],
	[DUET_HELD, "Tickets held for Duet"],
	[UNTRUSTED_HELD, "Repo not trusted on its seat"],
	[SHORTLIST_FAILED, "Ticket list failed"],
	[RESUMES_TAKE_SLOTS, "Resuming paused sessions first"],
	[UNPROVEN_CAP, "Waiting on any session's next act"],
	[RESUME_DUE_WAIT, "All plans used up; a resume is due"],
	[LIMIT_HELD_WAIT, "All plans used up; a session waits"],
]);

/** @type {Map<string, string>} */
const DETAILED_WAITING_WORDS = new Map([
	[PROBE_HOLD_WAIT, "Probe hold"],
	[LAUNCH_HELD, "Launches held by"],
	[CHECKOUTS_HELD, "Tickets held"],
]);

const REPOS_NOTE = ["Unticked repos still supply bumps and blockers"];

// ruled, #2525 Q1
const LOOP_BLOCK_ROWS = 3;
// guess, #8686
const REPOS_NOTE_ROWS = 2;
const SWITCH_COLUMN = "Refill loop  ".length;
// guess, #8686
const GUTTER = 2;
const PHRASE_BREAK = " · ";

const GAP = { text: "", role: /** @type {Role} */ ("secondary") };
const SPARE_GAP = { ...GAP, spare: true };

/** @typedef {"name"|"value"|"secondary"|"needsYou"} Role */

/** @typedef {import("./refill-panel-input.js").Cell} Cell */

/** @type {Record<Role, {rgb: [number, number, number], bold?: boolean}>} */
const ROLE_STYLES = {
	name: { rgb: [0xf2, 0xf2, 0xf2], bold: true },
	value: { rgb: [0xf2, 0xf2, 0xf2] },
	secondary: { rgb: [0x94, 0x94, 0x94] },
	needsYou: { rgb: [0xff, 0xd7, 0x00] },
};

/**
 * @typedef {{seat: string, keyVar: string, why: string}
 *   | {seat: null, why: string}
 *   | {seat: string, keyVar: string, grantUsd: number, headroomUsd: number, exhausted: boolean,
 *     creditsExpired: boolean, creditReadAt: number|null,
 *     creditReadFailure: string|null, creditReadTriedAt: number|null,
 *     runningReadAt: number|null, noLaunchLeft: boolean, running: number}} OverflowKey
 * @typedef {Exclude<OverflowKey, {why: string}>} ReadKey
 * @typedef {{running: boolean, stopRequested: boolean,
 *   stop: {reason: string, at: number, detail: string}|null, crashed: boolean,
 *   paused: {by: string, at: number, why?: string}|null,
 *   lastTick: {at: number, idle: import("./refill-decide.js").Idle|null,
 *     paused: boolean, planWait: {resets: number|null}|null}|null,
 *   concurrency: import("./seat-aliases.js").ConcurrencyView,
 *   mode: "normal"|"away"|null,
 *   handedOffSinceAway: number,
 *   repos: {name: string, root: string, ticked: boolean, disabled: string|null}[],
 *   goal: ReturnType<typeof import("./refill-goal.js").buildGoalStatus>,
 *   seats: import("./refill-commands.js").SeatsView,
 *   overflow: OverflowKey[],
 *   burnMode: ReturnType<typeof import("./burn-mode.js").readBurnState>}} PanelStatus
 */

/** @typedef {{on: boolean, landed: boolean, landedAt?: number}} Pending */

/** @typedef {{on: boolean, code: number, lines: string[]}} BurnReport */

/** @typedef {import("./refill-notice.js").Notice & {at: number, held?: boolean}} PressNote */

/**
 * @template Note
 * @typedef {{pending: Pending|null, note: Note|null}} PressState
 */

/**
 * @returns {PressState<never>}
 */
const buildPressState = () => ({ pending: null, note: null });

/**
 * @returns {{loop: PressState<PressNote>, away: PressState<PressNote>,
 *   burn: PressState<BurnReport>, goal: PressState<PressNote>,
 *   plan: PressState<PressNote>,
 *   repos: Record<string, PressState<PressNote>>}}
 */
const buildPresses = () => ({
	loop: buildPressState(),
	away: buildPressState(),
	burn: buildPressState(),
	goal: buildPressState(),
	plan: buildPressState(),
	repos: {},
});

/** @typedef {ReturnType<typeof buildPresses>} Presses */

/** @param {Presses} presses */
function buildPressList({ repos, ...controls }) {
	return [...Object.values(controls), ...Object.values(repos)];
}

/** @typedef {{text: string, caret: number}} GoalEdit */

/** @typedef {import("./refill-panel-input.js").Key} Key */

/** @typedef {() => ReturnType<Runner>} FocusReturner */

/**
 * @typedef {import("./refill-panel-topic.js").TopicSet} TopicSet
 * @typedef {{text: string, found: TopicSet|null}} GoalResolve
 */

/**
 * @typedef {{status: PanelStatus|null, readError: string|null,
 *   presses: Presses,
 *   goalEdit: GoalEdit|null, goalResolve: GoalResolve|null,
 *   pointer: string|null, focusNote: string|null, scroll: number}} PanelView
 */

/**
 * @typedef {"on"|"off"|"pending"|"unknown"|"failed"} SwitchState
 * @typedef {"ticked"|"unticked"|"pending"|"disabled"} BoxState
 */

/**
 * @typedef {{text: string, role: Role, detail?: string, presses?: "loop",
 *   caret?: number, pointed?: boolean, spare?: boolean,
 *   at?: number, beside?: Row & {at: number},
 *   control?: {id: "loop"|"away"|"burn"|"goal"|"plan", state: SwitchState}
 *     | {id: "goalField"|"goalSave"|"goalCancel"}
 *     | {id: "repo", name: string, state: BoxState}}} Row
 */

/** @param {number} n */
const pad = (n) => String(n).padStart(2, "0");

/**
 * @param {number} at
 * @param {number} now
 */
function buildClock(at, now) {
	const d = new Date(at);
	const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
	if (localDate(d) === localDate(new Date(now))) return time;
	return `${localDate(d)} ${time}`;
}

/** @param {PanelStatus} status */
const buildCurrentTick = ({ lastTick, paused }) =>
	lastTick?.paused && !paused ? null : lastTick;

/** @type {Row} */
const NEEDS_YOU = { text: "needs you", role: "needsYou" };

/**
 * @param {PanelStatus} status
 * @param {number} now
 */
function buildWaitingRowText(status, now) {
	const tick = buildCurrentTick(status);
	if (tick?.planWait) {
		const { resets } = tick.planWait;
		return resets === null
			? "Waiting: a plan resets, its time unread"
			: `Waiting: a plan resets at ${buildClock(resets, now)}`;
	}
	const reason = tick?.idle?.reason;
	if (!reason || reason === NO_FREE_SLOT) return "";
	const lead = DETAILED_WAITING_WORDS.get(reason);
	if (lead !== undefined) return `${lead}${tick?.idle?.detail ?? ""}`;
	return WAITING_WORDS.get(reason) ?? reason;
}

/**
 * @param {NonNullable<PanelStatus["paused"]>} paused
 * @param {PanelStatus} status
 * @param {number} now
 * @returns {[Row, Row]}
 */
function buildPausedLines(paused, { running, crashed }, now) {
	if (crashed)
		return [
			NEEDS_YOU,
			{
				text: "It died while switched off · click to restart",
				role: "value",
				presses: "loop",
			},
		];
	const time = buildClock(paused.at, now);
	return [
		{
			text:
				paused.by === "founder"
					? `You switched it off at ${time}`
					: `Switched off at ${time} by ${paused.by}`,
			role: "value",
		},
		{
			text: running
				? "Switch on to carry on"
				: "Not running: switch on to start it",
			role: "secondary",
		},
	];
}

/**
 * @param {NonNullable<PanelStatus["stop"]>} stop
 * @param {number} now
 */
function buildStoppedText(stop, now) {
	const time = buildClock(stop.at, now);
	return stop.reason === "explicit"
		? `Stopped from the command line at ${time} · click to restart`
		: `Stopped at ${time}: ${stop.detail} · click to restart`;
}

/**
 * @param {PressNote|null} note
 * @param {number} now
 * @returns {note is PressNote}
 */
const isNoteShowing = (note, now) =>
	note !== null && (note.held === true || now - note.at < NOTE_SHOW_MS);

/** @param {boolean} on */
const buildTurningWord = (on) => `turning ${on ? "on" : "off"}…`;

/**
 * @param {number|null} from
 * @param {number|null} less
 * @param {(gap: number) => string} label
 */
const buildGapSegment = (from, less, label) =>
	from === null || less === null ? [] : [label(Math.max(0, from - less))];

/**
 * @param {number} at
 * @param {number} now
 */
const buildReadClock = (at, now) =>
	now - at <= POLL_MS ? "" : ` at ${buildClock(at, now)}`;

/**
 * @param {PanelStatus["concurrency"]["room"]} room
 * @param {number} now
 */
const buildRoomSegment = (room, now) =>
	room === null
		? []
		: buildGapSegment(
				room.ceiling,
				room.admitted,
				(gap) =>
					`room for ${gap}${buildReadClock(room.at, now)}${gap === 0 && room.boundBy ? `, bound by ${room.boundBy}` : ""}`,
			);

/** @param {number|null} printRuns */
const buildPrintRunSegment = (printRuns) =>
	printRuns ? [`${printRuns} print run${printRuns === 1 ? "" : "s"}`] : [];

/**
 * @param {PanelStatus["concurrency"]} concurrency
 * @param {number} now
 */
function buildUnreadText({ room, listingReadAt }, now) {
	return [
		listingReadAt === null
			? "Session list unread"
			: `Session list unread since ${buildClock(listingReadAt, now)}`,
		...buildRoomSegment(room, now),
	].join(" · ");
}

/**
 * @param {PanelStatus["concurrency"]} concurrency
 * @param {number} working
 * @param {number} now
 */
function buildCountedText(
	{ printRuns, live, waiting, listingReadAt, room },
	working,
	now,
) {
	const counts = [
		`${working} working`,
		...buildPrintRunSegment(printRuns),
		...buildGapSegment(
			live,
			working + (printRuns ?? 0),
			(gap) => `${gap} idle`,
		),
		...(waiting ?? []).map(
			(w) =>
				`${w.count} ${w.count === 1 ? "needs" : "need"} input on ${w.alias ?? buildPlanName(buildSeatName(w.seat))}`,
		),
	].join(" · ");
	const readClock =
		listingReadAt === null ? "" : buildReadClock(listingReadAt, now);
	return [`${counts}${readClock}`, ...buildRoomSegment(room, now)].join(" · ");
}

/**
 * @param {PanelStatus} status
 * @param {number} now
 */
const buildCountText = ({ concurrency }, now) =>
	concurrency.working === null
		? buildUnreadText(concurrency, now)
		: buildCountedText(concurrency, concurrency.working, now);

/**
 * @param {PanelStatus} status
 * @param {number} now
 * @returns {[Row, Row]}
 */
function buildObservedLines(status, now) {
	const { running, stopRequested, paused, crashed, stop } = status;
	if (stop)
		return [
			{ text: "off", role: "value" },
			{
				text: buildStoppedText(stop, now),
				role: "secondary",
				presses: "loop",
			},
		];
	if (paused) return buildPausedLines(paused, status, now);
	if (crashed)
		return [
			NEEDS_YOU,
			{
				text: "It died with no stop · click to restart",
				role: "value",
				presses: "loop",
			},
		];
	if (!running)
		return [
			{ text: "off", role: "value" },
			{
				text: "Not running: start it from the command line",
				role: "secondary",
			},
		];
	if (stopRequested)
		return [
			{ text: "off", role: "value" },
			{ text: "Stopping: sessions running finish", role: "secondary" },
		];
	return [
		{ text: buildCountText(status, now), role: "value" },
		{
			text: buildWaitingRowText(status, now),
			role: "secondary",
		},
	];
}

/**
 * @param {PanelStatus["overflow"]} overflow
 * @returns {ReadKey[]}
 */
const buildReadKeys = (overflow) =>
	overflow.flatMap((key) => ("why" in key ? [] : [key]));

/** @param {PanelStatus["seats"]} seats */
const isEveryPlanFull = (seats) => seats.readings.every((s) => s.weekFull);

/** @param {PanelStatus} status */
const isAllUsedUp = ({ seats, overflow }) =>
	isEveryPlanFull(seats) &&
	overflow.every((key) => !("why" in key) && key.noLaunchLeft);

/** @param {PanelStatus} status */
function buildKeysInPlanOrder({ seats, overflow }) {
	const plans = seats.readings.map((reading) => reading.seat);
	/** @param {OverflowKey} key */
	const rank = (key) => {
		const at = key.seat === null ? -1 : plans.indexOf(key.seat);
		return at === -1 ? plans.length : at;
	};
	return [...overflow].sort((a, b) => rank(a) - rank(b));
}

/**
 * @param {ReadKey} key
 * @param {number} now
 */
function buildKeyFigure(
	{ exhausted, headroomUsd, grantUsd, creditsExpired, creditReadAt },
	now,
) {
	const figure = `of $${Math.floor(grantUsd)}`;
	const usd = exhausted ? 0 : Math.floor(Math.max(headroomUsd, 0));
	if (creditReadAt === null) return `${exhausted ? "" : "~"}$${usd} ${figure}`;
	if (creditsExpired) return `expired (${describeAgo(creditReadAt, now)})`;
	return `$${usd} ${figure} (${describeAgo(creditReadAt, now)})`;
}

/**
 * @param {PanelStatus} status
 * @param {boolean} picksKey
 */
function buildNotSpendingReason(status, picksKey) {
	const { seats } = status;
	if (!isLaunching(status)) return "the loop is off";
	if (picksKey) return "nothing launching";
	if (seats.next) return "plans have room";
	return isEveryPlanFull(seats) ? "no credits left" : "waiting on a plan";
}

/**
 * @param {number} at
 * @param {number} now
 */
function describeAgo(at, now) {
	const s = Math.floor(Math.max(0, now - at) / 1000);
	return `${s < 60 ? `${s}s` : describeAge(s * 1000)} ago`;
}

/**
 * @param {ReadKey[]} keys
 * @param {number} now
 */
function buildRunningAge(keys, now) {
	const dated = keys.flatMap((key) =>
		key.runningReadAt === null ? [] : [key.runningReadAt],
	);
	if (dated.length === 0) return "";
	const at = Math.min(...dated);
	return now - at <= POLL_MS ? "" : ` (${describeAgo(at, now)})`;
}

/**
 * @param {PanelStatus} status
 * @param {number} now
 * @returns {{spending: boolean, text: string}}
 */
function buildSpendState(status, now) {
	const { seats, overflow } = status;
	const keys = buildReadKeys(overflow);
	const running = keys.reduce((sum, key) => sum + key.running, 0);
	const age = buildRunningAge(keys, now);
	if (running > 0)
		return {
			spending: true,
			text: `Spending now: ${running} on credits${age}`,
		};
	const picksKey = seats.next?.reason === "overflow";
	if (isLaunching(status) && picksKey && status.lastTick?.idle === null)
		return { spending: true, text: "Spending now: plans are full" };
	if (overflow.some((key) => "why" in key))
		return { spending: false, text: "Spending unknown" };
	return {
		spending: false,
		text: `Not spending: ${buildNotSpendingReason(status, picksKey)}${age}`,
	};
}

/**
 * @param {PanelStatus["seats"]["readings"][number]} reading
 * @param {number} now
 * @returns {string|null}
 */
function buildPlanFigure({ week, weekRead }, now) {
	if (weekRead.percent === null) return week === null ? null : `${week}% used`;
	const age =
		weekRead.at === null
			? null
			: describeAge(Math.max(0, now - Date.parse(weekRead.at)));
	if (weekRead.rolled)
		return `${weekRead.percent}% (reset, ${age ? `read ${age}` : "age ?"})`;
	return `${weekRead.percent}% used (${age ? `${age} ago` : "age ?"})`; // ruling:R7738-760
}

/** @param {string} seat */
const buildPlanName = (seat) => seat.replace(/^~\/\.?/, "");

/**
 * @param {PanelStatus["seats"]} seats
 * @param {Pending|null} pending
 * @returns {Row[]}
 */
function buildLaunchPlanRows({ readings }, pending) {
	const [first] = readings;
	if (!first || readings.length < 2) return [];
	const isLeft = readings.every((r) => first.seat <= r.seat);
	const side = isLeft ? "off" : "on";
	const state = pending ? "pending" : side;
	const words = pending ? "switching…" : buildPlanName(first.seat); // ruling:R8686-2
	return [buildSwitchRow("Launch on", { id: "plan", state }, words)];
}

/**
 * @param {PanelStatus} status
 * @param {Pending|null} pending
 * @param {number} now
 * @returns {Row[]}
 */
function buildPlanRows({ seats }, pending, now) {
	if (seats.readings.length === 0) return [];
	return [
		...buildLaunchPlanRows(seats, pending),
		{ text: "Weekly plan usage", role: "secondary" }, // ruling:R7738-756
		...seats.readings.flatMap((reading) => {
			/** @type {Role} */
			const role = "secondary";
			const figure = buildPlanFigure(reading, now);
			const noFigureText = reading.loggedOut ? "logged out" : "unread";
			const resets = reading.weekResets
				? buildClock(Date.parse(reading.weekResets), now)
				: "time unread";
			return [
				{
					text: `  ${buildPlanName(reading.seat)}  ${figure ?? noFigureText}`,
					role,
				},
				...(reading.loggedOut && figure !== null
					? [{ text: "    logged out", role }] // ruling:R8551-2
					: []),
				...(reading.weekFull ? [{ text: `    resets ${resets}`, role }] : []),
			];
		}),
	];
}

/**
 * @param {PanelStatus} status
 * @param {number} now
 * @returns {Row[]}
 */
function buildCreditRows(status, now) {
	if (status.overflow.length === 0) return [];
	const { spending, text } = buildSpendState(status, now);
	/** @type {Role} */
	const role = spending ? "value" : "secondary";
	return [
		{ text: "API credits left", role },
		...buildKeysInPlanOrder(status).flatMap((key) => {
			const name = buildPlanName(buildSeatLabel({ seat: key.seat }));
			/** @type {Role} */
			const secondary = "secondary";
			if ("why" in key)
				return [{ text: `  ${name}  unread: ${key.why}`, role: secondary }];
			const figure = { text: `  ${name}  ${buildKeyFigure(key, now)}`, role };
			if (key.creditReadFailure === null) return [figure];
			const tried =
				key.creditReadTriedAt === null
					? ""
					: ` ${describeAgo(key.creditReadTriedAt, now)}`;
			return [
				figure,
				{
					text: `    Console read failed${tried}: ${key.creditReadFailure}`,
					role: secondary,
				},
			];
		}),
		!spending && isAllUsedUp(status)
			? { text: "Plans and API credits all used up", role: "value" }
			: { text: `  ${text}`, role },
	];
}

/**
 * @param {PanelView} view
 * @param {number} now
 * @returns {Row[]}
 */
function buildUsageRows({ status, presses }, now) {
	if (!status) return [];
	const blocks = [
		buildPlanRows(status, presses.plan.pending, now),
		buildCreditRows(status, now),
	];
	return blocks.flatMap((rows) => (rows.length > 0 ? [...rows, GAP] : []));
}

/**
 * @param {PanelView} view
 * @param {number} now
 * @returns {[Row, Row]}
 */
function buildLoopLines({ status, readError, presses }, now) {
	const { pending, note } = presses.loop;
	if (pending)
		return [
			{ text: buildTurningWord(pending.on), role: "value" },
			{
				text: pending.on ? "" : "Turning off when this check ends",
				role: "secondary",
			},
		];
	if (!status)
		return [
			{
				text: readError ? "Status unreadable" : "Reading the loop…",
				role: "value",
			},
			{ text: readError ?? "", role: "secondary" },
		];
	const [first, observed] = buildObservedLines(status, now);
	const shown = [note, presses.plan.note].find((n) => isNoteShowing(n, now));
	return [
		first,
		shown ? { text: buildNoticeText(shown), role: "value" } : observed,
	];
}

/**
 * @param {Row[]} rows
 * @param {number} count
 * @param {number} width
 * @returns {Row[]}
 */
function buildRowBlock(rows, count, width) {
	const said = rows
		.filter((row) => row.text !== "")
		.flatMap((row) => buildWrappedRows(row, width));
	const missing = Math.max(count - said.length, 0);
	return [...said, ...Array.from({ length: missing }, () => GAP)];
}

/** @param {PanelStatus} status */
const isLaunching = ({ running, stopRequested, paused }) =>
	running && !stopRequested && !paused;

/**
 * @param {PanelView} view
 * @returns {"on"|"off"|"pending"|"unknown"}
 */
function buildLoopState({ status, presses }) {
	if (presses.loop.pending) return "pending";
	if (!status) return "unknown";
	return isLaunching(status) ? "on" : "off";
}

/**
 * @param {PanelView} view
 * @returns {SwitchState}
 */
function buildBurnState({ status, presses: { burn } }) {
	if (burn.pending) return "pending";
	if (burn.note && burn.note.code !== 0) return "failed";
	if (!status || status.burnMode.on === null) return "unknown";
	if (status.burnMode.disagreeing.length > 0) return "failed";
	return status.burnMode.on ? "on" : "off";
}

/** @type {Record<SwitchState, string>} */
const SWITCH_TEXT = {
	on: "[on]",
	off: "[off]",
	pending: "[…]",
	unknown: "[?]",
	failed: "[!]",
};

/**
 * @param {string} name
 * @param {Extract<NonNullable<Row["control"]>, {state: SwitchState}>} control
 * @param {string} detail
 * @returns {Row}
 */
const buildSwitchRow = (name, control, detail) => ({
	text: name.padEnd(SWITCH_COLUMN) + SWITCH_TEXT[control.state],
	role: "name",
	control,
	...(detail && { detail }),
});

/** @type {Record<BoxState, string>} */
const BOX_TEXT = {
	ticked: "[✓]",
	unticked: "[ ]",
	pending: "[…]",
	disabled: "[-]",
};

/**
 * @param {PanelView} view
 * @returns {{state: "on"|"off"|"pending"|"unknown", words: string}}
 */
function buildAwayState({ status, presses: { away } }) {
	if (away.pending)
		return {
			state: "pending",
			words: buildTurningWord(away.pending.on),
		};
	if (!status?.mode) return { state: "unknown", words: "" };
	if (status.mode !== "away") return { state: "off", words: AWAY_OFF_WORD };
	const count = status.handedOffSinceAway;
	return { state: "on", words: count > 0 ? `${count} handed off` : "" };
}

/**
 * @param {PanelView} view
 * @returns {Row}
 */
function buildAwayRow(view) {
	const { state, words } = buildAwayState(view);
	return buildSwitchRow("Away", { id: "away", state }, words);
}

/**
 * @param {PanelView} view
 * @param {number} now
 * @returns {Row}
 */
function buildAwayNoteRow({ status, presses }, now) {
	const { note } = presses.away;
	if (isNoteShowing(note, now))
		return { text: `Away: ${buildNoticeText(note)}`, role: "value" };
	return status && !status.mode
		? { text: `Away: ${NO_CONTROL_TEXT}`, role: "secondary" }
		: GAP;
}

/**
 * @param {PanelStatus["burnMode"]|undefined} burnMode
 * @returns {Row[]}
 */
function buildBurnMachineRows(burnMode) {
	if (burnMode?.error) return [{ text: burnMode.error, role: "secondary" }];
	if (!burnMode?.disagreeing.length) return [];
	return [
		{
			text: `Off the routing file's settings: ${burnMode.disagreeing.join(", ")}`,
			role: "value",
		},
	];
}

/**
 * @param {BurnReport} report
 * @returns {Row[]}
 */
function buildBurnReportRows({ on, code, lines }) {
	if (code === 0 && lines.length === 0) return [];
	return [
		{
			text: `burn-mode.sh ${on ? "on" : "off"}: exit ${code}`,
			role: "value",
		},
		...lines.map((text) => ({
			text,
			role: /** @type {Role} */ ("secondary"),
		})),
	];
}

/**
 * @param {PanelView} view
 * @returns {Row[]}
 */
function buildBurnRows(view) {
	const state = buildBurnState(view);
	const { status } = view;
	const { pending, note: report } = view.presses.burn;
	const word = pending ? buildTurningWord(pending.on) : "";
	const press = buildBurnPress(view);
	/** @type {Row[]} */
	const below = [
		...buildBurnMachineRows(status?.burnMode),
		...(report ? buildBurnReportRows(report) : []),
		...(state === "failed" && press
			? [
					{
						text: `Click runs burn-mode.sh ${press.on ? "on" : "off"}`,
						role: /** @type {Role} */ ("secondary"),
					},
				]
			: []),
	];
	return [buildSwitchRow("Burn mode", { id: "burn", state }, word), ...below];
}

/**
 * @param {PanelView} view
 * @returns {SwitchState}
 */
function buildGoalState({ status, presses }) {
	if (presses.goal.pending) return "pending";
	if (!status) return "unknown";
	return status.goal ? "on" : "off";
}

/**
 * @param {PanelView} view
 * @param {number} now
 * @returns {Row}
 */
function buildGoalField({ status, goalEdit, goalResolve }, now) {
	/** @type {Row["control"]} */
	const control = { id: "goalField" };
	if (goalEdit)
		return {
			text: goalEdit.text,
			role: "value",
			caret: goalEdit.caret,
			control,
		};
	if (goalResolve)
		return {
			text: goalResolve.found
				? goalResolve.text
				: `resolving "${goalResolve.text}"…`,
			role: "value",
			control,
		};
	const goal = status?.goal;
	if (!goal)
		return {
			text: status ? "No goal: running bare" : "",
			role: "secondary",
			control,
		};
	const progress = buildProgressText(goal, (at) => buildClock(at, now));
	return { text: `${goal.text}${progress}`, role: "value", control };
}

/**
 * @param {PressNote} note
 * @returns {Row[]}
 */
function buildGoalNoteRows({ reason, remedy }) {
	return [
		{ text: reason, role: "value" },
		{ text: remedy ?? "", role: "value" },
	];
}

/** @type {Row} */
const GOAL_CANCEL_ROW = {
	text: "Cancel · Esc",
	role: "value",
	control: { id: "goalCancel" },
};

/**
 * @param {TopicSet|null} found
 * @returns {Row[]}
 */
function buildTopicPressRows(found) {
	if (!found) return [GOAL_CANCEL_ROW];
	const { length } = found.issues;
	return [
		{
			text: `Save ${length === 1 ? "this one" : `these ${length}`} · Enter`,
			role: "value",
			control: { id: "goalSave" },
		},
		GOAL_CANCEL_ROW,
	];
}

/**
 * @param {TopicSet} found
 * @returns {Row[]}
 */
function buildTopicSetRows({ issues, dropped }) {
	const spans = new Set(issues.map((i) => i.repo)).size > 1;
	return [
		...(dropped > 0
			? [
					{
						text: `${dropped} dropped: not open in a ticked repo`,
						role: /** @type {Role} */ ("secondary"),
					},
				]
			: []),
		...issues.map(({ repo, number, title }) => ({
			text: `${spans ? repo : ""}#${number}`,
			detail: title,
			role: /** @type {Role} */ ("value"),
		})),
	];
}

/**
 * @param {string[]} lines
 * @returns {Row[]}
 */
const buildCaptionRows = (lines) =>
	lines.map((text) => ({ text, role: "secondary" }));

/**
 * @param {PanelView} view
 * @param {number} now
 * @returns {Row[]}
 */
function buildUnderGoalRows({ goalResolve, presses }, now) {
	if (goalResolve) return buildTopicPressRows(goalResolve.found);
	const { note } = presses.goal;
	return isNoteShowing(note, now)
		? buildGoalNoteRows(note)
		: buildCaptionRows(GOAL_CAPTION);
}

/**
 * @param {PanelView} view
 * @param {number} now
 * @returns {Row[]}
 */
function buildGoalRows(view, now) {
	const state = buildGoalState(view);
	const { pending } = view.presses.goal;
	const settling = pending?.on ? "setting…" : buildTurningWord(false);
	return [
		buildSwitchRow("Goal", { id: "goal", state }, pending ? settling : ""),
		buildGoalField(view, now),
		...buildUnderGoalRows(view, now),
	];
}

/**
 * @param {PanelStatus["repos"][number]} repo
 * @param {Pending|null|undefined} pending
 * @returns {Row}
 */
function buildRepoRow({ name, ticked, disabled }, pending) {
	const settled = ticked ? "ticked" : "unticked";
	const pressed = pending ? "pending" : settled;
	const state = disabled ? "disabled" : pressed;
	return {
		text: `${BOX_TEXT[state]} ${name}`,
		role: disabled || (!ticked && !pending) ? "secondary" : "value",
		control: { id: "repo", name, state },
	};
}

/**
 * @param {Row[]} rows
 * @param {number} width
 * @returns {Row[]}
 */
function buildRepoGrid(rows, width) {
	const half = Math.ceil(rows.length / 2);
	const [left, right] = [rows.slice(0, half), rows.slice(half)];
	/** @param {Row[]} side */
	const countCells = (side) =>
		Math.max(0, ...side.map((row) => [...row.text].length));
	const at = countCells(left) + GUTTER;
	const lines =
		at + countCells(right) > width
			? rows
			: left.map((row, i) =>
					right[i] ? { ...row, beside: { ...right[i], at } } : row,
				);
	return lines.flatMap((row, i) => (i === 0 ? [row] : [GAP, row]));
}

/**
 * @param {Row[]} rows
 * @param {number} count
 * @param {number} width
 * @returns {Row[]}
 */
const buildClippedRows = (rows, count, width) =>
	rows.length <= count
		? rows
		: rows.slice(0, count).map((row, i) => ({
				...row,
				text: i === count - 1 ? fitText(`${row.text}…`, width) : row.text,
			}));

/**
 * @param {PanelView} view
 * @param {number} now
 * @param {number} width
 * @returns {Row[]}
 */
function buildReposRows({ status, presses }, now, width) {
	if (!status) return [];
	const { repos } = status;
	const onCount = repos.filter((r) => r.ticked && !r.disabled).length;
	const notes = repos.flatMap(({ name }) => {
		const note = presses.repos[name]?.note ?? null;
		if (!isNoteShowing(note, now)) return [];
		const text = buildNoticeText(note);
		const lead = text.startsWith(`${name}: `) ? "" : `${name}: `;
		return [{ text: lead + text, role: /** @type {Role} */ ("value") }];
	});
	const reasons = repos.flatMap(({ name, disabled }) =>
		disabled ? [`${name}: ${disabled}`] : [],
	);
	return [
		{
			text: "Repos".padEnd(SWITCH_COLUMN - GUTTER),
			detail: `${onCount} of ${repos.length} on`,
			role: "name",
		},
		...buildClippedRows(
			buildRowBlock(
				notes.length > 0 ? notes : buildCaptionRows(REPOS_NOTE),
				REPOS_NOTE_ROWS,
				width,
			),
			REPOS_NOTE_ROWS,
			width,
		),
		...buildRepoGrid(
			repos.map((repo) =>
				buildRepoRow(repo, presses.repos[repo.name]?.pending),
			),
			width,
		),
		...(reasons.length > 0 ? [GAP, ...buildCaptionRows(reasons)] : []),
	];
}

/** @param {PanelView} view */
const isFieldOpen = ({ goalEdit, goalResolve }) =>
	goalEdit !== null || goalResolve !== null;

/**
 * @param {Row} row
 * @returns {string|null}
 */
function buildPointerKey({ control }) {
	if (!control) return null;
	if (control.id !== "repo") return control.id;
	return control.state === "disabled" ? null : `repo:${control.name}`;
}

/** @param {Row[]} rows */
const buildPointerKeys = (rows) => {
	const inReadingOrder = [...rows, ...rows.flatMap((row) => row.beside ?? [])];
	return [
		...new Set(
			inReadingOrder.map(buildPointerKey).filter((key) => key !== null),
		),
	];
};

/**
 * @template {Row} T
 * @param {T} row
 * @param {string} pointer
 * @returns {T}
 */
const pointRow = (row, pointer) => ({
	...row,
	...(buildPointerKey(row) === pointer && { pointed: true }),
	...(row.beside && { beside: pointRow(row.beside, pointer) }),
});

/** @param {Row} row */
const buildHalves = (row) => (row.beside ? [row, row.beside] : [row]);

/** @param {Row} row */
const findPointedHalf = (row) => buildHalves(row).find((half) => half.pointed);

/**
 * @param {PanelView} view
 * @param {number} now
 * @param {number} width
 * @returns {Row[]}
 */
function buildPointedRows(view, now, width) {
	const rows = buildUnpointedRows(view, now, width);
	const { pointer } = view;
	return pointer === null || isFieldOpen(view)
		? rows
		: rows.map((row) => pointRow(row, pointer));
}

/**
 * @param {PanelView} view
 * @param {number} now
 * @param {number} width
 * @returns {Row[]}
 */
function buildUnpointedRows(view, now, width) {
	const state = buildLoopState(view);
	return [
		buildSwitchRow("Refill loop", { id: "loop", state }, ""),
		...buildRowBlock(buildLoopLines(view, now), LOOP_BLOCK_ROWS, width),
		...buildUsageRows(view, now),
		SPARE_GAP,
		buildAwayRow(view),
		buildAwayNoteRow(view, now),
		...buildBurnRows(view),
		GAP,
		...buildGoalRows(view, now),
		SPARE_GAP,
		GAP,
		...(view.goalResolve?.found
			? buildTopicSetRows(view.goalResolve.found)
			: buildReposRows(view, now, width)),
		...(isFieldOpen(view)
			? []
			: [
					GAP,
					...(view.focusNote
						? [
								{
									text: `Focus stayed here: ${view.focusNote}`,
									role: /** @type {Role} */ ("value"),
								},
							]
						: []),
					...buildCaptionRows(KEY_HINT),
				]),
	];
}

/** @param {PanelView} view */
function buildLoopPress({ status, presses }) {
	if (presses.loop.pending || !status) return null;
	if (status.paused) return { argv: ["set", "--resume"], on: true };
	if (isLaunching(status)) return { argv: ["set", "--pause"], on: false };
	if (!status.running && (status.crashed || status.stop))
		return { argv: ["set", "--resume"], on: true };
	return null;
}

/** @param {PanelView} view */
function buildPlanPress({ status, presses }) {
	if (presses.plan.pending || !status) return null;
	const seats = status.seats.readings.map((r) => r.seat);
	const names = seats.toSorted();
	const at = names.indexOf(seats[0] ?? "");
	const plan = names[(at + 1) % names.length];
	return plan ? { argv: ["set", "--launch-on", plan], on: true } : null;
}

/** @param {PanelView} view */
function buildAwayPress({ status, presses }) {
	if (presses.away.pending || !status?.mode) return null;
	return status.mode === "away"
		? { argv: ["set", "--normal"], on: false }
		: { argv: ["set", "--away"], on: true };
}

/** @param {PanelView} view */
function buildBurnPress({ status, presses }) {
	if (presses.burn.pending || !status || status.burnMode.on === null)
		return null;
	const { on, disagreeing } = status.burnMode;
	return { on: disagreeing.length > 0 ? on : !on };
}

/**
 * @param {GoalEdit} edit
 * @param {Key} key
 * @returns {GoalEdit}
 */
function buildEditAfter({ text, caret }, key) {
	const chars = [...text];
	const before = chars.slice(0, caret);
	const after = chars.slice(caret);
	/**
	 * @param {string[]} head
	 * @param {string[]} tail
	 */
	const buildEdited = (head, tail) => ({
		text: [...head, ...tail].join(""),
		caret: head.length,
	});
	if ("text" in key) return buildEdited([...before, ...key.text], after);
	if (key.name === "backspace") return buildEdited(before.slice(0, -1), after);
	if (key.name === "delete") return buildEdited(before, after.slice(1));
	if (key.name === "left") return { text, caret: Math.max(caret - 1, 0) };
	if (key.name === "right")
		return { text, caret: Math.min(caret + 1, chars.length) };
	if (key.name === "home") return { text, caret: 0 };
	if (key.name === "end") return { text, caret: chars.length };
	return { text, caret };
}

/**
 * @param {PanelView} view
 * @param {string} name
 */
function buildRepoPress({ status, presses }, name) {
	const repo = status?.repos.find((r) => r.name === name);
	if (!repo || repo.disabled || presses.repos[name]?.pending) return null;
	const on = !repo.ticked;
	return { on, argv: ["set", on ? "--tick" : "--untick", name] };
}

const CLEAN_FLIP_KEPT_LINE = /^(warning|error):/;

/**
 * @param {boolean} on
 * @param {RunResult} result
 * @returns {BurnReport}
 */
function buildBurnReport(on, { code, stdout, stderr }) {
	const lines = `${stderr}\n${stdout}`
		.split("\n")
		.map((l) => l.trimEnd())
		.filter((l) => (code === 0 ? CLEAN_FLIP_KEPT_LINE.test(l) : Boolean(l)));
	return { on, code, lines };
}

/**
 * @param {BurnReport} report
 * @param {PanelStatus} status
 */
const isBurnReportOutlived = ({ on, code }, { burnMode }) =>
	code !== 0 && burnMode.on === on && burnMode.disagreeing.length === 0;

/**
 * @param {Pending} pending
 * @param {PanelStatus} status
 * @param {number} now
 */
function isLoopPressSettled(pending, status, now) {
	const { paused, running, lastTick } = status;
	if (pending.on)
		return running || now - (pending.landedAt ?? now) >= RESUME_SHOW_MS;
	if (!paused) return true;
	return !running || (lastTick?.at ?? 0) >= paused.at;
}

/**
 * @param {unknown} v
 * @returns {v is PanelStatus}
 */
function isPanelStatus(v) {
	const s = asObject(v);
	return (
		typeof s?.running === "boolean" &&
		Array.isArray(s.repos) &&
		Array.isArray(s.overflow) &&
		asObject(s.concurrency) !== null &&
		asObject(s.seats) !== null
	);
}

/**
 * @param {string} stdout
 * @returns {PanelStatus|string}
 */
function parseStatus(stdout) {
	try {
		/** @type {unknown} */
		const parsed = JSON.parse(stdout);
		return isPanelStatus(parsed) ? parsed : "status --json is no refill status";
	} catch (err) {
		return `status --json: ${caught(err).message}`;
	}
}

/**
 * @typedef {{code: number, stdout: string, stderr: string}} RunResult
 * @typedef {(argv: string[]) => Promise<RunResult>} Runner
 * @typedef {(text: string, repos: import("./refill-panel-topic.js").TickedRepo[],
 *   signal: AbortSignal) => Promise<import("./refill-panel-topic.js").TopicResult>} TopicResolver
 */

/** @param {RunResult} result */
const buildFailureText = ({ code, stderr }) =>
	/\S[^\n]*/.exec(stderr)?.[0].trim() ?? `exit ${code}`;

/**
 * @param {RunResult} result
 * @returns {import("./refill-notice.js").Notice|null}
 */
function buildSetNote(result) {
	const said = asObject(
		orFallback(/** @returns {unknown} */ () => JSON.parse(result.stdout), null),
	);
	const note = [said?.refused, said?.warning].find(isNotice) ?? null;
	return note || result.code === 0
		? note
		: buildNotice(buildFailureText(result));
}

/**
 * @param {{run: Runner, runBurn: Runner, now: () => number,
 *   resolveTopic: TopicResolver, returnFocus: FocusReturner, height: () => number,
 *   columns: () => number, onChange: () => void}} deps
 */
function createPanel({
	run,
	runBurn,
	now,
	resolveTopic,
	returnFocus,
	height,
	columns,
	onChange,
}) {
	/** @type {PanelView} */
	const view = {
		status: null,
		readError: null,
		presses: buildPresses(),
		goalEdit: null,
		goalResolve: null,
		pointer: null,
		focusNote: null,
		scroll: 0,
	};
	const buildViewRows = () =>
		buildRows(view, now(), { columns: columns(), height: height() });
	let focusGone = false;
	let returning = false;
	let reading = false;
	let readAgain = false;
	/** @type {AbortController|null} */
	let resolveAbort = null;

	/**
	 * @param {PanelStatus|string} parsed
	 * @param {Set<Pending>} landedBefore
	 */
	function takeRead(parsed, landedBefore) {
		if (typeof parsed === "string") {
			view.status = null;
			view.readError = parsed;
			return;
		}
		view.status = parsed;
		view.readError = null;
		const { presses } = view;
		for (const press of buildPressList(presses)) {
			const { pending } = press;
			if (!pending || !landedBefore.has(pending)) continue;
			if (press !== presses.loop || isLoopPressSettled(pending, parsed, now()))
				press.pending = null;
		}
		if (presses.burn.note && isBurnReportOutlived(presses.burn.note, parsed))
			presses.burn.note = null;
	}

	async function refreshStatus() {
		if (reading) {
			readAgain = true;
			return;
		}
		reading = true;
		const landedBefore = new Set(
			buildPressList(view.presses).flatMap(({ pending }) =>
				pending?.landed ? [pending] : [],
			),
		);
		const result = await run(["status", "--json"]);
		reading = false;
		takeRead(
			result.code === 0 ? parseStatus(result.stdout) : buildFailureText(result),
			landedBefore,
		);
		onChange();
		if (readAgain) {
			readAgain = false;
			await refreshStatus();
		}
	}

	async function pressBurn() {
		const press = buildBurnPress(view);
		if (!press) return;
		const { burn } = view.presses;
		const pending = { on: press.on, landed: false };
		burn.pending = pending;
		burn.note = null;
		onChange();
		const result = await runBurn([press.on ? "on" : "off"]);
		if (result.code === 0) pending.landed = true;
		else burn.pending = null;
		burn.note = buildBurnReport(press.on, result);
		onChange();
		await refreshStatus();
	}

	/** @param {string} name */
	function ensureRepoPress(name) {
		const { repos } = view.presses;
		repos[name] = repos[name] ?? buildPressState();
		return repos[name];
	}

	/**
	 * @param {PressState<PressNote>} state
	 * @param {import("./refill-notice.js").Notice} said
	 */
	function takeNote(state, said) {
		const note = { ...said, at: now() };
		state.note = note;
		if (said.box !== null) ensureRepoPress(said.box).note = note;
	}

	/** @param {PressState<PressNote>} state */
	function clearNote(state) {
		const copy = state.note?.box && view.presses.repos[state.note.box];
		if (copy) copy.note = null;
		state.note = null;
	}

	/**
	 * @param {{argv: string[], on: boolean}|null} press
	 * @param {PressState<PressNote>} state
	 */
	async function runLoopPress(press, state) {
		if (!press) return;
		/** @type {Pending} */
		const pending = { on: press.on, landed: false };
		state.pending = pending;
		clearNote(state);
		onChange();
		const result = await run([...press.argv, "--json"]);
		const said = buildSetNote(result);
		if (result.code === 0) {
			pending.landed = true;
			pending.landedAt = now();
		} else state.pending = null;
		if (said) takeNote(state, said);
		onChange();
		await refreshStatus();
	}

	/** @param {string} name */
	async function pressRepo(name) {
		const press = buildRepoPress(view, name);
		if (!press) return;
		const { goal, repos } = view.presses;
		for (const repo of Object.values(repos)) repo.note = null;
		if (goal.note?.held) goal.note = null;
		await runLoopPress(press, ensureRepoPress(name));
	}

	function cancelResolve() {
		resolveAbort?.abort();
		resolveAbort = null;
		view.goalResolve = null;
		onChange();
	}

	function beginGoalEdit() {
		if (!view.status || view.presses.goal.pending) return;
		const text = view.goalResolve?.text ?? view.status.goal?.text ?? "";
		cancelResolve();
		view.goalEdit = { text, caret: [...text].length };
		clearNote(view.presses.goal);
		onChange();
	}

	/** @param {boolean} closedEdit */
	async function pressGoalSwitch(closedEdit) {
		if (view.presses.goal.pending) return;
		if (view.goalResolve) cancelResolve();
		else if (view.status?.goal) await clearGoal();
		else if (!closedEdit) beginGoalEdit();
	}

	async function clearGoal() {
		await runLoopPress(
			{ argv: ["set", "--clear-goal"], on: false },
			view.presses.goal,
		);
	}

	/** @param {GoalEdit} edit */
	async function saveGoal({ text }) {
		view.goalEdit = null;
		const typed = text.trim();
		if (typed === "") {
			if (view.status?.goal) await clearGoal();
			else onChange();
			return;
		}
		if (parseGoalForm(typed) === null) await resolveGoal(typed);
		else
			await runLoopPress(
				{ argv: ["set", `--goal=${typed}`], on: true },
				view.presses.goal,
			);
	}

	/** @param {string} text */
	async function resolveGoal(text) {
		if (!view.status) {
			takeResolveFailure(view.readError ?? "the loop's status is unread");
			onChange();
			return;
		}
		const repos = view.status.repos.filter(
			(repo) => repo.ticked && !repo.disabled,
		);
		/** @type {GoalResolve} */
		const request = { text, found: null };
		const abort = new AbortController();
		resolveAbort = abort;
		view.goalResolve = request;
		clearNote(view.presses.goal);
		onChange();
		const result = await resolveTopic(text, repos, abort.signal);
		if (view.goalResolve !== request) return;
		resolveAbort = null;
		if ("why" in result) {
			view.goalResolve = null;
			takeResolveFailure(result.why);
			await leaveUnlessOpen();
			return;
		}
		request.found = result;
		const rows = buildViewRows();
		revealRow(rows, rows.findIndex(isSaveRow));
		onChange();
	}

	/** @param {string} why */
	function takeResolveFailure(why) {
		view.presses.goal.note = {
			...buildNotice("Topic not resolved", why),
			at: now(),
			held: true,
		};
	}

	async function saveTopic() {
		const resolved = view.goalResolve;
		if (!resolved?.found) return;
		view.goalResolve = null;
		const refs = resolved.found.issues.map((i) => `${i.repo}#${i.number}`);
		await runLoopPress(
			{
				argv: [
					"set",
					`--goal-issues=${refs.join(",")}`,
					`--goal-text=${resolved.text}`,
				],
				on: true,
			},
			view.presses.goal,
		);
	}

	async function leave() {
		view.pointer = null;
		view.focusNote = null;
		onChange();
		if (focusGone || returning) return;
		returning = true;
		const result = await returnFocus();
		returning = false;
		if (result.code === 0) return;
		view.focusNote = buildFailureText(result);
		showPointer();
		onChange();
	}

	async function leaveUnlessOpen() {
		if (!isFieldOpen(view)) await leave();
	}

	async function leaveUnlessTyping() {
		if (!view.goalEdit) await leave();
	}

	/**
	 * @param {() => Promise<void>} press
	 * @param {() => Promise<void>} leaveAfter
	 */
	async function pressThenLeave(press, leaveAfter) {
		await Promise.all([press(), leaveAfter()]);
	}

	/** @param {Key} key */
	async function pressTopicKey(key) {
		if (!("name" in key)) return;
		if (key.name === "enter" && !bringIntoView(isSaveRow))
			await pressThenLeave(saveTopic, leaveUnlessOpen);
		if (key.name === "escape") {
			cancelResolve();
			await leaveUnlessOpen();
		}
	}

	/**
	 * @param {GoalEdit} edit
	 * @param {Key} key
	 */
	async function pressEditKey(edit, key) {
		if ("name" in key && key.name === "enter") {
			if (bringIntoView((row) => row.caret !== undefined)) return;
			await pressThenLeave(() => saveGoal(edit), leaveUnlessOpen);
			return;
		}
		if ("name" in key && key.name === "escape") {
			view.goalEdit = null;
			await leaveUnlessOpen();
			return;
		}
		view.goalEdit = buildEditAfter(edit, key);
		const rows = buildViewRows();
		revealRow(
			rows,
			rows.findIndex((row) => row.caret !== undefined),
		);
		onChange();
	}

	/**
	 * @param {Row[]} rows
	 * @param {number} index
	 */
	function isRowDrawn(rows, index) {
		const { first, count } = buildWindow(rows.length, height(), view.scroll);
		return index >= first && index < first + count;
	}

	/**
	 * @param {Row[]} rows
	 * @param {number} index
	 */
	function revealRow(rows, index) {
		if (index < 0 || isRowDrawn(rows, index)) return;
		const { first } = buildWindow(rows.length, height(), view.scroll);
		view.scroll =
			index < first
				? index
				: index - Math.max(countDrawnRows(height()) - 1, 1) + 1;
	}

	/**
	 * @param {(row: Row) => boolean} isWanted
	 * @returns {boolean}
	 */
	function bringIntoView(isWanted) {
		const rows = buildViewRows();
		const at = rows.findIndex(isWanted);
		if (at < 0 || isRowDrawn(rows, at)) return false;
		revealRow(rows, at);
		onChange();
		return true;
	}

	/** @param {number} delta */
	function scrollRows(delta) {
		const count = buildViewRows().length;
		const { first } = buildWindow(count, height(), view.scroll);
		const next = buildWindow(count, height(), first + delta).first;
		if (next === first) return;
		view.scroll = next;
		onChange();
	}

	/** @param {number} notches */
	const scrollBy = (notches) => scrollRows(notches * WHEEL_ROWS);

	function buildFirstPointerKey() {
		const rows = buildViewRows();
		const { first, count } = buildWindow(rows.length, height(), view.scroll);
		const showing = rows.slice(first, first + count);
		return buildPointerKeys(showing)[0] ?? buildPointerKeys(rows)[0] ?? null;
	}

	function showPointer() {
		if (view.pointer !== null) return;
		view.pointer = buildFirstPointerKey();
		onChange();
	}

	function takeFocus() {
		focusGone = false;
		showPointer();
	}

	function loseFocus() {
		focusGone = true;
		if (view.pointer === null) return;
		view.pointer = null;
		onChange();
	}

	/** @param {-1|1} step */
	function movePointer(step) {
		if (view.pointer === null) view.pointer = buildFirstPointerKey();
		else {
			const keys = buildPointerKeys(buildViewRows());
			const at = keys.indexOf(view.pointer);
			view.pointer =
				keys[Math.min(Math.max(at + step, 0), keys.length - 1)] ?? null;
		}
		const rows = buildViewRows();
		revealRow(
			rows,
			view.pointer === buildPointerKeys(rows).at(-1)
				? rows.length - 1
				: rows.findIndex((row) => findPointedHalf(row)),
		);
		onChange();
	}

	async function pressPointedRow() {
		if (bringIntoView((row) => findPointedHalf(row) !== undefined)) return;
		await pressRow(
			buildViewRows()
				.flatMap(buildHalves)
				.find((half) => half.pointed),
			false,
		);
	}

	/** @param {Key} key */
	async function pressPointerKey(key) {
		if ("text" in key) {
			if (key.text === " " && !key.pasted && view.pointer !== null)
				await pressPointedRow();
			return;
		}
		if (key.name === "escape") await leaveUnlessOpen();
		if (key.name === "up") movePointer(-1);
		if (key.name === "down") movePointer(1);
	}

	/** @param {Key} key */
	async function pressKey(key) {
		if (view.goalResolve) await pressTopicKey(key);
		else if (view.goalEdit) await pressEditKey(view.goalEdit, key);
		else await pressPointerKey(key);
	}

	/** @param {Cell} cell */
	async function click(cell) {
		const terminalRow = cell.row;
		const rows = buildViewRows();
		const scrollWindow = buildWindow(rows.length, height(), view.scroll);
		const markStep = findMarkStep(scrollWindow, terminalRow, height());
		if (markStep !== 0) {
			scrollRows(markStep * Math.max(scrollWindow.count - 1, 1));
			await leaveUnlessTyping();
			return;
		}
		const row = findDrawnHalf(rows, cell, height(), view.scroll);
		const closedEdit =
			view.goalEdit !== null && row?.control?.id !== "goalField";
		if (closedEdit) {
			view.goalEdit = null;
			onChange();
		}
		await pressThenLeave(() => pressRow(row, closedEdit), leaveUnlessTyping);
	}

	/**
	 * @param {Row|undefined} row
	 * @param {boolean} closedEdit
	 */
	async function pressRow(row, closedEdit) {
		const control = row?.control;
		if (control === undefined) {
			if (row?.presses === "loop")
				await runLoopPress(buildLoopPress(view), view.presses.loop);
			return;
		}
		switch (control.id) {
			case "goal":
				await pressGoalSwitch(closedEdit);
				break;
			case "goalField":
				if (!view.goalEdit) beginGoalEdit();
				break;
			case "goalSave":
				await saveTopic();
				break;
			case "goalCancel":
				cancelResolve();
				break;
			case "loop":
				await runLoopPress(buildLoopPress(view), view.presses.loop);
				break;
			case "away":
				await runLoopPress(buildAwayPress(view), view.presses.away);
				break;
			case "plan":
				await runLoopPress(buildPlanPress(view), view.presses.plan);
				break;
			case "burn":
				await pressBurn();
				break;
			case "repo":
				await pressRepo(control.name);
				break;
		}
	}

	return {
		view,
		refreshStatus,
		click,
		missClick: leaveUnlessTyping,
		pressKey,
		buildViewRows,
		scrollBy,
		takeFocus,
		loseFocus,
	};
}

/** @param {number} height */
const countDrawnRows = (height) => Math.max(height - TOP_ROW + 1, 0);

/** @param {number} rowCount */
const countUnscrolledHeight = (rowCount) => rowCount + TOP_ROW - 1;

/**
 * @param {number} rowCount
 * @param {number} height
 * @param {number} scroll
 */
function buildWindow(rowCount, height, scroll) {
	const room = countDrawnRows(height);
	const lastFirst = Math.max(rowCount - room, 0);
	const first = Math.max(Math.min(scroll, lastFirst), 0);
	const markBelow = first < lastFirst && room > 1;
	return {
		first,
		count: markBelow ? room - 1 : room,
		markAbove: first > 0,
		markBelow,
	};
}

/**
 * @param {ReturnType<typeof buildWindow>} scrollWindow
 * @param {number} terminalRow
 * @param {number} height
 */
function findMarkStep({ markAbove, markBelow }, terminalRow, height) {
	if (markAbove && terminalRow === TOP_ROW - 1) return -1;
	return markBelow && terminalRow === height ? 1 : 0;
}

/** @param {Row} row */
const isSaveRow = (row) => row.control?.id === "goalSave";

/**
 * @param {Row} row
 * @param {number} column
 */
const pickHalf = (row, column) =>
	row.beside && column >= LEFT_COLUMN + row.beside.at ? row.beside : row;

/**
 * @param {Row[]} rows
 * @param {Cell} cell
 * @param {number} height
 * @param {number} scroll
 * @returns {Row|undefined}
 */
function findDrawnHalf(rows, { row, column }, height, scroll) {
	const { first, count } = buildWindow(rows.length, height, scroll);
	const at = row - TOP_ROW;
	if (at < 0 || at >= count) return;
	const drawn = rows[at + first];
	return drawn && pickHalf(drawn, column);
}

/** @param {string} text */
const buildDrawableChars = (text) => [...text.replace(/\p{Cc}+/gu, " ")];

/**
 * @param {Row["control"]} control
 * @returns {control is Extract<NonNullable<Row["control"]>, {state: unknown}>}
 */
const isImaged = (control) => control !== undefined && "state" in control;

/** @param {number} columns */
const countRowCells = (columns) => columns - (LEFT_COLUMN - 1) * 2;

/**
 * @param {string} text
 * @param {number} width
 * @returns {string[]}
 */
function buildWrappedLines(text, width) {
	const chars = buildDrawableChars(text);
	if (chars.length <= width || width < 1) return [chars.join("")];
	const found = chars.findIndex((char) => char !== " ");
	const indent = found > 0 && found < width ? found : 0;
	const room = width - indent;
	const margin = " ".repeat(indent);
	const lines = [];
	let rest = chars.slice(indent);
	while (rest.length > room) {
		const phrase = rest
			.slice(0, room + 1)
			.join("")
			.lastIndexOf(PHRASE_BREAK);
		const after = [...rest.join("").slice(phrase + PHRASE_BREAK.length)];
		if (phrase > 0 && after.length <= room)
			return [
				...lines,
				margin + rest.join("").slice(0, phrase),
				margin + after.join(""),
			];
		const space = rest.lastIndexOf(" ", room);
		const cut = space > 0 ? space : room;
		lines.push(margin + rest.slice(0, cut).join("").trimEnd());
		rest = [...rest.slice(cut).join("").trimStart()];
	}
	return rest.length > 0 ? [...lines, margin + rest.join("")] : lines;
}

/**
 * @param {Row} row
 * @param {number} width
 * @returns {Row[]}
 */
const buildWrappedRows = (row, width) =>
	isImaged(row.control) || row.caret !== undefined || row.detail
		? [row]
		: buildWrappedLines(row.text, width).map((text, i) => ({
				...row,
				text,
				pointed: row.pointed && i === 0,
			}));

/**
 * @param {PanelView} view
 * @returns {PanelView}
 */
const buildRestingView = (view) => ({
	...view,
	presses: buildPresses(),
	goalEdit: null,
	goalResolve: null,
	focusNote: null,
});

/**
 * @param {PanelView} view
 * @param {number} now
 * @param {{columns: number, height: number}} size
 * @returns {Row[]}
 */
function buildRows(view, now, { columns, height }) {
	const width = countRowCells(columns);
	/** @param {PanelView} shown */
	const buildAllRows = (shown) =>
		buildPointedRows(shown, now, width).flatMap((row) =>
			buildWrappedRows(row, width),
		);
	const rows = buildAllRows(view);
	const fits =
		buildAllRows(buildRestingView(view)).length <= countDrawnRows(height);
	return fits ? rows : rows.filter((row) => !row.spare);
}

/**
 * @param {string} text
 * @param {number} width
 */
function fitText(text, width) {
	const chars = buildDrawableChars(text);
	return chars.length > width
		? `${chars.slice(0, Math.max(width - 1, 0)).join("")}…`
		: chars.join("");
}

/**
 * @param {Row} row
 * @param {number} width
 * @param {boolean} hovered
 */
function buildImagedRow({ text, control }, width, hovered) {
	if (!isImaged(control)) return null;
	const mark =
		control.id === "repo"
			? BOX_TEXT[control.state]
			: SWITCH_TEXT[control.state];
	const { cells, sixel } = buildControlImage(control, hovered);
	const at = [...text.slice(0, text.indexOf(mark))].length;
	if (at + cells > width) return null;
	return { at, sixel, text: text.replace(mark, " ".repeat(cells)) };
}

/**
 * @param {Row[]} rows
 * @param {Cell} cell
 * @param {number} height
 * @param {number} scroll
 * @returns {Cell|null}
 */
const findHoverCell = (rows, cell, height, scroll) => {
	const half = findDrawnHalf(rows, cell, height, scroll);
	return isImaged(half?.control)
		? { row: cell.row, column: LEFT_COLUMN + (half?.at ?? 0) }
		: null;
};

/**
 * @param {Row[]} rows
 * @param {number} columns
 * @param {number} height
 * @param {{images?: boolean, hover?: Cell|null, scroll?: number}} [options]
 */
function buildFrame(
	rows,
	columns,
	height,
	{ images = false, hover = null, scroll = 0 } = {},
) {
	const width = countRowCells(columns);
	let cursor = "";
	let placed = "";
	const { first, count, markAbove, markBelow } = buildWindow(
		rows.length,
		height,
		scroll,
	);
	/** @param {string} text @param {number} terminalRow */
	const buildMarkLine = (text, terminalRow) =>
		buildFrameLine({ text, role: "secondary" }, terminalRow, width).text;
	const above = buildMarkLine(markAbove ? MORE_ABOVE_MARK : "", TOP_ROW - 1);
	const below = markBelow ? buildMarkLine(MORE_BELOW_MARK, height) : "";
	const drawn = rows
		.slice(first, first + count)
		.flatMap((row, i) => buildHalves(row).map((half) => ({ half, row, i })))
		.map(({ half, row, i }) => {
			const terminalRow = TOP_ROW + i;
			const start = half.at ?? 0;
			const isHovered =
				hover?.row === terminalRow && pickHalf(row, hover.column) === half;
			const imaged =
				images && terminalRow < height
					? buildImagedRow(half, width - start, isHovered)
					: null;
			if (imaged)
				placed += `${ESC}[${terminalRow};${LEFT_COLUMN + start + imaged.at}H${imaged.sixel}`;
			const line = buildFrameLine(
				{ ...half, text: imaged?.text ?? half.text },
				terminalRow,
				width - start,
			);
			cursor = line.cursor || cursor;
			return line.text;
		})
		.join("");
	const frame = `${ESC}[?25l${above}${drawn}${below}${ESC}[J${placed}${cursor}`;
	return placed ? `${SYNC_ON}${frame}${SYNC_OFF}` : frame;
}

/**
 * @param {Row} row
 * @param {number} terminalRow
 * @param {number} width
 */
function buildFrameLine(
	{ text, detail, role, caret, pointed, at = 0 },
	terminalRow,
	width,
) {
	const { rgb, bold } = ROLE_STYLES[role];
	const start = caret === undefined ? 0 : Math.max(caret - width + 1, 0);
	const chars =
		caret === undefined
			? [...fitText(detail ? `${text}  ${detail}` : text, width)]
			: buildDrawableChars(text).slice(start, start + width);
	const textChars = [...text].length;
	return {
		cursor:
			caret === undefined
				? ""
				: `${ESC}[${terminalRow};${LEFT_COLUMN + caret - start}H${ESC}[?25h`,
		text: [
			`${ESC}[${terminalRow};${at + 1}H${pointed ? POINTER_MARK : " "}`,
			`${ESC}[${terminalRow};${LEFT_COLUMN + at}H`,
			bold ? `${ESC}[1m` : "",
			`${ESC}[38;2;${rgb.join(";")}m`,
			chars.slice(0, textChars).join(""),
			`${ESC}[22m`,
			chars.slice(textChars).join(""),
			`${ESC}[0m${ESC}[K`,
		].join(""),
	};
}

module.exports = {
	ESC,
	POLL_MS,
	buildFrame,
	findHoverCell,
	countUnscrolledHeight,
	createPanel,
};
