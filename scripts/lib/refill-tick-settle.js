const { batchesOf } = require("./refill-batch.js");
const {
	isLive,
	isResumedSincePark,
	isStepResume,
	launchName,
} = require("./refill-block-core.js");
const {
	buildResumeWaitLine,
	decideTick,
	isClashSkip,
	isUntrustedSkip,
	isParkRoutingMode,
	buildControlBarText,
	isLaunchBarred,
	isStopRequested,
} = require("./refill-decide.js");
const { buildErrorText } = require("./caught.js");
const { buildGoalProgress } = require("./refill-goal.js");
const {
	buildFrontierReadText,
	buildLaunchLine,
	buildSkipText,
	buildUntrustedTexts,
	handedOffSince,
	launchesSince,
	summaryOf,
} = require("./refill-loop.js");
const { buildSeatName } = require("./refill-seats.js");
const {
	batchLaunching,
	lateStopped,
	tickSettled,
} = require("./refill-state.js");
const {
	buildLoggedOutLines,
	loggedOutAfter,
	seatTriedAfter,
} = require("./seat-reading.js");
const { unclosedLaunches } = require("./unclosed-launch.js");
const {
	buildOverflowStartLines,
	buildStartLabel,
	firstOverflowStart,
	planSeatBasisOf,
} = require("./overflow-notice.js");

/** @typedef {import("./refill-loop.js").Control} Control */
/** @typedef {import("./refill-loop.js").ControlRead} ControlRead */
/** @typedef {import("./refill-loop.js").LoopLaunch} LoopLaunch */
/** @typedef {import("./refill-state.js").LoopState} LoopState */
/** @typedef {import("./refill-state.js").Hold} Hold */
/** @typedef {import("./refill-batch.js").BatchOutcome} BatchOutcome */
/** @typedef {import("./refill-loop.js").FrontierRead} FrontierRead */
/** @typedef {import("./parked.js").ParkMarkerRead} ParkMarkerRead */

// guess, workflow-core#2012
const HISTORY_KEPT = 50;
// guess, workflow-core#3839
const UNCLOSED_KEPT = 50;
// guess, workflow-core#2561
const LINE_SKIPS = 3;
const CLASH_COUNT = "on a clash";

/**
 * @param {Pick<LoopState, "handedOff">} state
 * @param {import("./refill-decide.js").AwaySwitch|undefined} away
 * @param {LoopLaunch[]} launches
 * @param {number} now
 */
function nextHandedOff(state, away, launches, now) {
	if (!away) return state.handedOff;
	const parked = launches.filter(
		(l) => l.parkedAway === true && l.parkStopped === now,
	).length;
	return {
		from: away.since,
		count: handedOffSince(state, away.since) + parked,
	};
}

/**
 * @param {import("./refill-decide.js").Skip[]} held
 * @param {Hold[]} before
 * @param {number} now
 * @param {"normal"|"away"} mode
 * @returns {Hold[]}
 */
const holdsOf = (held, before, now, mode) =>
	held.flatMap((h) => {
		const since = sinceOf(h, before);
		if (since !== undefined) return [{ ...h, since }];
		return isParkRoutingMode(mode) ? [{ ...h, since: now }] : [];
	});

/**
 * @param {import("./refill-decide.js").Skip} h
 * @param {Hold[]} before
 */
const sinceOf = (h, before) =>
	before.find((b) => b.root === h.root && b.number === h.number)?.since;

/**
 * @param {import("./refill-decide.js").Skip[]} skipped
 * @param {Hold[]} before
 * @param {number} now
 * @returns {Hold[]}
 */
const clashHoldsOf = (skipped, before, now) =>
	skipped
		.filter(isClashSkip)
		.map((s) => ({ ...s, since: sinceOf(s, before) ?? now }));

/**
 * @param {LoopLaunch} l
 * @param {LoopLaunch[]} launches
 */
const isUnresumedPark = (l, launches) =>
	l.parkStopped !== undefined &&
	l.jobId !== null &&
	!isResumedSincePark(l, launches);

/**
 * @param {(root: string) => ParkMarkerRead[]|null} readMarkers
 * @returns {(l: LoopLaunch) => boolean}
 */
function buildIsParkMarked(readMarkers) {
	/** @type {Map<string, ParkMarkerRead[]|null>} */
	const byRoot = new Map();
	return (l) => {
		if (!byRoot.has(l.root)) byRoot.set(l.root, readMarkers(l.root));
		const markers = byRoot.get(l.root);
		return (
			!markers ||
			markers.some(
				(m) =>
					(l.sessionId !== undefined && m.sessionId === l.sessionId) ||
					(l.jobId !== null && m.job?.jobId === l.jobId),
			)
		);
	};
}

/**
 * @param {LoopLaunch[]} launches
 * @param {(l: LoopLaunch) => boolean} isParkMarked
 */
function keptLaunches(launches, isParkMarked) {
	const settledAt = (/** @type {LoopLaunch} */ l) =>
		l.finishedAt ?? l.launchedAt;
	const capped = new Set(
		launches
			.filter((l) => !isLive(l))
			.sort((a, b) => settledAt(a) - settledAt(b))
			.slice(-HISTORY_KEPT)
			.concat(unclosedLaunches(launches).slice(-UNCLOSED_KEPT)),
	);
	return launches.filter(
		(l) =>
			isLive(l) ||
			capped.has(l) ||
			(isUnresumedPark(l, launches) && isParkMarked(l)),
	);
}

/**
 * @param {Control|null} control
 * @param {number} now
 */
const isControlBarred = (control, now) =>
	buildControlBarText(control, now) !== null;

/**
 * @param {import("./refill-decide.js").Launch[][]} batches
 * @param {() => string|null} barOf
 * @param {(batch: import("./refill-decide.js").Launch[]) => BatchOutcome} launch
 * @returns {Outcome}
 */
function launchUntilBarred(batches, barOf, launch) {
	/** @type {Outcome} */
	const outcome = {
		launched: [],
		refused: [],
		barred: null,
		heldOnAdmission: false,
	};
	for (const [i, batch] of batches.entries()) {
		const bar = barOf();
		if (bar !== null) {
			outcome.barred = { by: bar, unreached: batches.slice(i).flat() };
			break;
		}
		const r = launch(batch);
		outcome.launched.push(...r.launched);
		outcome.refused.push(...r.refused);
		if (r.heldOnAdmission) outcome.heldOnAdmission = true;
		else if (r.launched.length > 0) outcome.heldOnAdmission = false;
		const { resumeRefused: reason } = r;
		if (reason) {
			outcome.refused.push(
				...batches
					.slice(i + 1)
					.flat()
					.map((l) => ({ launch: l, reason })),
			);
			break;
		}
	}
	return outcome;
}

/**
 * @param {{root: string, prompt: string}[]} launches
 */
const buildLaunchesLine = (launches) => launches.map(launchName).join("; ");

/**
 * @param {Extract<import("./refill-decide.js").Decision, {idle: unknown}>} d
 * @param {FrontierRead|null} read
 */
function frontierNotes(d, read) {
	if (read === null) return [];
	const skipped = d.skipped.filter((s) => !isUntrustedSkip(s));
	/** @type {Map<string, number>} */
	const counts = new Map();
	for (const s of skipped) {
		const why = isClashSkip(s) ? CLASH_COUNT : s.why;
		counts.set(why, (counts.get(why) ?? 0) + 1);
	}
	return [
		buildFrontierReadText(read),
		...(counts.size > 0
			? [
					`skipped ${[...counts].map(([why, n]) => `${n} ${why}`).join(", ")}`,
					`first ${skipped.slice(0, LINE_SKIPS).map(buildSkipText).join(", ")}`,
				]
			: []),
	];
}

/** @param {import("./refill-decide.js").Skip[]} skipped */
function clashNotes(skipped) {
	const clashes = skipped.filter(isClashSkip);
	return clashes.length > 0
		? [
				`deferred ${clashes.length} ${CLASH_COUNT}: ${clashes.slice(0, LINE_SKIPS).map(buildSkipText).join(", ")}`,
			]
		: [];
}

/**
 * @typedef {BatchOutcome & {barred: {by: string,
 *   unreached: import("./refill-decide.js").Launch[]}|null,
 *   heldOnAdmission: boolean}} Outcome
 */

/** @param {Outcome} o */
const buildOutcomeLine = (o) =>
	[
		...(o.launched.length > 0 ? [buildLaunchLine(o.launched)] : []),
		...[...Map.groupBy(o.refused, (r) => r.reason)].map(
			([reason, rs]) =>
				`refused ${buildLaunchesLine(rs.map((r) => r.launch))}: ${reason}`,
		),
		...(o.barred
			? [
					`not dispatched ${buildLaunchesLine(o.barred.unreached)}: ${o.barred.by}`,
				]
			: []),
	].join("; ");

/**
 * @param {import("./refill-decide.js").Decision} d
 * @param {Outcome} outcome
 * @param {{freeSlots: number|null, probes: import("./seat-reading.js").Probe[], read: FrontierRead|null,
 *   resumesDue: number, resumesStarted: number}} seen
 */
function buildTickLine(
	d,
	outcome,
	{ freeSlots, probes, read, resumesDue, resumesStarted },
) {
	if ("stop" in d) return summaryOf(d);
	const head = d.launches.length > 0 ? buildOutcomeLine(outcome) : summaryOf(d);
	const notes = [
		...(resumesDue > 0
			? [`resumed ${resumesStarted} of ${resumesDue} due`]
			: []),
		...(d.launches.length === 0
			? [
					...(freeSlots === null ? [] : [`free slots: ${freeSlots}`]),
					...frontierNotes(d, read),
				]
			: []),
		...(d.launches.length > 0 && read ? [buildFrontierReadText(read)] : []),
		...(d.launches.length > 0 ? clashNotes(d.skipped) : []),
		...buildUntrustedTexts(d.skipped),
		...(probes.length > 0
			? [`probed ${probes.map((p) => `${p.seat}: ${p.outcome}`).join(", ")}`]
			: []),
	];
	return `${head}${notes.length > 0 ? ` (${notes.join("; ")})` : ""}`;
}

/**
 * @param {import("./refill-decide.js").Decision} d
 * @param {import("./refill-decide.js").SizedSeat[]} seats
 */
const buildCapHeldLines = (d, seats) =>
	"stop" in d
		? []
		: (d.capHeld ?? []).map(({ line, seat }) =>
				buildResumeWaitLine(
					line,
					seats.some((s) => s.seat === seat && s.loggedOut)
						? `${buildSeatName(seat)} is logged out`
						: `the cap on ${buildSeatName(seat)} has no fit left`,
				),
			);

/**
 * @param {import("./refill-decide.js").Decision} d
 * @param {number} at
 */
const stoppedOf = (d, at) =>
	"stop" in d ? { at, reason: d.stop, detail: d.detail } : null;

/**
 * @param {import("./refill-decide.js").TickInput} input
 * @param {LoopLaunch[]} launches
 * @param {number|null} since
 * @param {{readOmittedDirs: () => string[], log: (line: string) => void}} io
 * @returns {import("./overflow-notice.js").OverflowStart|null}
 */
function recordOverflowStart(input, launches, since, io) {
	const first = firstOverflowStart(launches, since);
	if (first === null) return null;
	/** @type {string[]} */
	let omitted = [];
	try {
		omitted = io.readOmittedDirs();
	} catch (err) {
		io.log(`credentials scan failed: ${buildErrorText(err)}`);
	}
	const start = {
		at: first.at,
		seat: first.launch.seat,
		...(first.launch.keyVar ? { keyVar: first.launch.keyVar } : {}),
		planSeats: input.seats.map(planSeatBasisOf),
		omitted,
	};
	io.log(
		`first overflow launch on ${buildStartLabel(start)}: ${buildOverflowStartLines(start).join("; ")}`,
	);
	return start;
}

/**
 * @param {import("./seat-reading.js").LoggedOut} before
 * @param {import("./seat-reading.js").Probe[]} probes
 * @param {import("./refill-decide.js").TickInput} input
 * @param {(line: string) => void} log
 */
function settleLoggedOut(before, probes, input, log) {
	if (isLaunchBarred(input, input.now)) return before;
	const after = loggedOutAfter(before, probes, input.now);
	for (const line of buildLoggedOutLines(before, after)) log(line);
	return after;
}

/**
 * @typedef {(resumes: import("./refill-decide.js").HeldResume[],
 *   launches: LoopLaunch[], isStopped: () => boolean,
 *   record: (launches: LoopLaunch[]) => void) =>
 *   {launches: LoopLaunch[], started: number, waiting: boolean}} ResumeHeld
 */

/**
 * @param {import("./refill-decide.js").Decision} decision
 * @param {LoopLaunch[]} launches
 * @param {{readControl: () => ControlRead, resumeHeld: ResumeHeld,
 *   now: () => number}} io
 * @param {(launches: LoopLaunch[]) => void} record
 */
const resumeDecided = (decision, launches, io, record) =>
	"stop" in decision
		? { launches, started: 0, waiting: false }
		: io.resumeHeld(
				decision.resumes,
				launches,
				() => isControlBarred(io.readControl().control, io.now()),
				record,
			);

/** @param {import("./refill-decide.js").TickInput} input */
const dueCount = (input) => input.resumable?.length ?? 0;

/**
 * @param {LoopState["goalProgress"]} before
 * @param {FrontierRead|null} read
 * @param {number} now
 */
const goalProgressAfter = (before, read, now) =>
	read === null ? before : buildGoalProgress(before, read.goal, now);

/**
 * @param {import("./refill-decide.js").TickInput} input
 * @param {LoopLaunch[]} launches
 */
const leftDue = (input, launches) =>
	(input.resumable ?? []).filter((r) =>
		launches.some((l) => l.jobId === r.jobId && isStepResume(l)),
	);

/**
 * @param {import("./refill-decide.js").Decision} decision
 * @param {boolean} waiting
 */
const buildLaunchBatches = (decision, waiting) =>
	"stop" in decision || waiting ? [] : batchesOf(decision.launches);

/**
 * @param {import("./refill-decide.js").Decision} decision
 * @param {number} at
 * @param {string} summary
 */
const buildLastTick = (decision, at, summary) => ({
	at,
	summary,
	...("stop" in decision
		? {}
		: {
				skipped: decision.skipped,
				idle: decision.idle,
				...(decision.planWait ? { planWait: decision.planWait } : {}),
			}),
});

/**
 * @param {{input: import("./refill-decide.js").TickInput,
 *   decision: import("./refill-decide.js").Decision, state: LoopState,
 *   judged: LoopLaunch[], probes: import("./seat-reading.js").Probe[], read: FrontierRead|null,
 *   probeBrokenRoots: string[], bootedAt?: number, sameBootRestart?: true,
 *   away?: import("./refill-decide.js").AwaySwitch}} tick
 * @param {{readControl: () => ControlRead,
 *   launchBatch: (batch: import("./refill-decide.js").Launch[]) => BatchOutcome,
 *   resumeHeld: ResumeHeld,
 *   runReview: (lastRunOn: string|null, now: number) => string|null,
 *   updateState: (transition: import("./refill-state.js").Transition) =>
 *     LoopState,
 *   readOmittedDirs: () => string[],
 *   readParkMarkersOrNull: (root: string) => ParkMarkerRead[]|null,
 *   log: (line: string) => void, now: () => number}} io
 * @returns {{decision: import("./refill-decide.js").Decision,
 *   launched: number, heldOnAdmission: boolean}}
 */
function settleTick(
	{
		input,
		decision,
		state,
		judged,
		probes,
		read,
		probeBrokenRoots,
		bootedAt,
		sameBootRestart,
		away,
	},
	io,
) {
	/** @type {LoopLaunch[]} */
	const launchedSoFar = [];
	const isParkMarked = buildIsParkMarked(io.readParkMarkersOrNull);
	/** @type {(launches: LoopLaunch[],
	 *   launching?: import("./refill-batch.js").Launching) => LoopState} */
	const record = (launches, launching) =>
		io.updateState(
			batchLaunching(keptLaunches(launches, isParkMarked), state, {
				bootedAt,
				sameBootRestart,
				...(launching
					? {
							inFlight: {
								launching,
								launchCount: {
									from: input.runFrom,
									count:
										launchesSince(state, input.runFrom) + launchedSoFar.length,
								},
							},
						}
					: {}),
			}),
		);
	const {
		launches: afterResumes,
		started,
		waiting,
	} = resumeDecided(decision, judged, io, record);
	const outcome = launchUntilBarred(
		buildLaunchBatches(decision, waiting),
		() => buildControlBarText(io.readControl().control, io.now()),
		(batch) => {
			record([...afterResumes, ...launchedSoFar], { at: io.now(), batch });
			const r = io.launchBatch(batch);
			launchedSoFar.push(...r.launched);
			return r;
		},
	);
	const summary = buildTickLine(decision, outcome, {
		freeSlots: isLaunchBarred(input, input.now) ? null : input.freeSlots,
		probes,
		read,
		resumesDue: dueCount(input),
		resumesStarted: started,
	});
	for (const line of buildCapHeldLines(decision, input.seats)) io.log(line);
	io.log(summary);
	const loggedOut = settleLoggedOut(state.loggedOut, probes, input, io.log);
	const overflowStart = recordOverflowStart(
		input,
		[...afterResumes, ...outcome.launched],
		state.overflowStart?.at ?? null,
		io,
	);
	const settledState = io.updateState(
		tickSettled(
			{
				launches: keptLaunches(
					[...afterResumes, ...outcome.launched],
					isParkMarked,
				),
				lastTick: buildLastTick(decision, input.now, summary),
				stopped: stoppedOf(decision, input.now),
				held:
					"stop" in decision || read === null
						? state.held
						: [
								...holdsOf(decision.held, state.held, input.now, input.mode),
								...clashHoldsOf(decision.skipped, state.held, input.now),
							],
				launchCount: {
					from: input.runFrom,
					count: launchesSince(state, input.runFrom) + outcome.launched.length,
				},
				handedOff: nextHandedOff(state, away, judged, input.now),
				overflowStart: overflowStart ?? state.overflowStart,
				goalProgress: goalProgressAfter(state.goalProgress, read, input.now),
				probeBrokenRoots,
				seatTriedAt: seatTriedAfter(state.seatTriedAt, probes, input.now),
				loggedOut,
				bootedAt,
				sameBootRestart,
			},
			state,
		),
	);
	const reviewRunOn = io.runReview(settledState.reviewRunOn, input.now);
	const reread = "stop" in decision ? null : io.readControl();
	const late =
		reread === null || !isStopRequested(reread.control)
			? null
			: decideTick({
					...input,
					stopRequested: true,
					controlDamaged: reread.damaged,
					resumable: leftDue(input, afterResumes),
				});
	if (late) io.log(summaryOf(late));
	if (late || reviewRunOn !== settledState.reviewRunOn)
		io.updateState(
			lateStopped(
				(late && stoppedOf(late, io.now())) ?? settledState.stopped,
				reviewRunOn,
			),
		);
	return {
		decision: late ?? decision,
		launched: outcome.launched.length + started,
		heldOnAdmission: outcome.heldOnAdmission,
	};
}

module.exports = { buildLaunchesLine, settleTick };
