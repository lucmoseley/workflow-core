// #7707
const { isTerminalAgent } = require("./agent-liveness.js");
const {
	IDLE_RETYPE_MS,
	IDLE_TRIES,
	RESUMED_IDLE_MS,
} = require("./block-act.js");
const { buildLoopComment } = require("./loop-comment.js");
const { parkedPromptOf } = require("./loop-prompts.js");
const { iso, launchName } = require("./refill-block-core.js");
const { hasJobEnded } = require("./refill-blocks.js");

/**
 * @typedef {import("./refill-loop.js").LoopLaunch} LoopLaunch
 * @typedef {import("./refill-blocks.js").BlockedLaunch} BlockedLaunch
 * @typedef {import("./refill-blocks.js").Tick} Tick
 * @typedef {{seenAt: number, tries: number, typedAt?: number,
 *   spent?: true}} WokenPark
 */

/**
 * @param {LoopLaunch} l
 * @returns {l is BlockedLaunch & {parkStopped: number}}
 */
const isParkStopped = (l) =>
	l.parkStopped !== undefined && l.jobId !== null && l.block !== undefined;

/**
 * @param {BlockedLaunch & {parkStopped: number}} l
 * @param {LoopLaunch[]} launches
 * @param {Tick} seen
 */
function isWokenIdle(l, launches, { agents, io }) {
	if (!agents?.some((a) => a.id === l.jobId && !isTerminalAgent(a)))
		return false;
	const resumedByLoop = launches.some(
		(x) => x !== l && x.jobId === l.jobId && x.launchedAt > l.parkStopped,
	);
	return (
		!resumedByLoop && !hasJobEnded(l, io) && io.jobStateOf(l)?.tempo === "idle"
	);
}

/** @param {LoopLaunch} l */
function dropRecord(l) {
	if (l.wokenPark === undefined) return l;
	const { wokenPark: _, ...rest } = l;
	return rest;
}

/**
 * @param {BlockedLaunch & {parkStopped: number}} l
 * @param {WokenPark} rec
 * @param {Tick} seen
 * @returns {LoopLaunch}
 */
function typeParkPrompt(l, rec, { now, io }) {
	const name = launchName(l);
	if (rec.tries >= IDLE_TRIES) {
		if (rec.spent) return l;
		io.log(
			`stopped typing into ${name}, woken from its ${l.block.cause} park and still idle after ${rec.tries} typed resumes`,
		);
		return { ...l, wokenPark: { ...rec, spent: true } };
	}
	const failed = io.type(l, parkedPromptOf(l.block.cause));
	const tried = { ...rec, tries: rec.tries + 1, typedAt: now };
	const line = `${failed ? "could not resume" : "resumed"} ${name}, woken from its ${l.block.cause} park of ${iso(l.parkStopped)} and idle with no prompt since ${iso(rec.seenAt)}, by typing into the live session, try ${tried.tries} of ${IDLE_TRIES}${failed ? `: ${failed}` : ""}`;
	io.log(line);
	if (!failed) io.comment(l, buildLoopComment(`${line}.`));
	return { ...l, wokenPark: tried };
}

/**
 * @param {BlockedLaunch & {parkStopped: number}} l
 * @param {Tick} seen
 * @returns {LoopLaunch}
 */
function judgeWoken(l, seen) {
	const was = l.wokenPark;
	const turned = seen.io.hasTurnedSince(l, was?.typedAt ?? l.parkStopped);
	if (turned === null) return l;
	if (turned) return dropRecord(l);
	const rec = was ?? { seenAt: seen.now, tries: 0 };
	const due =
		rec.typedAt === undefined
			? rec.seenAt + RESUMED_IDLE_MS
			: rec.typedAt + IDLE_RETYPE_MS;
	if (seen.now < due) return was ? l : { ...l, wokenPark: rec };
	return typeParkPrompt(l, rec, seen);
}

/**
 * @param {LoopLaunch[]} launches
 * @param {Tick} seen
 * @returns {LoopLaunch[]}
 */
function actOnWokenParks(launches, seen) {
	if (!seen.agents) return launches;
	return launches.map((l) =>
		isParkStopped(l) && isWokenIdle(l, launches, seen)
			? judgeWoken(l, seen)
			: dropRecord(l),
	);
}

module.exports = { actOnWokenParks };
