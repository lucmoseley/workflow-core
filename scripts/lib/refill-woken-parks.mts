import { isTerminalAgent } from "./agent-liveness.js";
import { blockAct } from "./block-act.js";
import { buildLoopComment } from "./loop-comment.js";
import { parkedPromptOf } from "./loop-prompts.js";
import { iso, launchName } from "./refill-block-core.js";
import { hasJobEnded } from "./refill-blocks.js";

type LoopLaunch = import("./refill-loop.js").LoopLaunch;
type BlockedLaunch = import("./refill-blocks.js").BlockedLaunch;
type Tick = import("./refill-blocks.js").Tick;
type ParkStopped = BlockedLaunch & { parkStopped: number };

export type WokenPark =
	| { seenAt: number; tries: 0 }
	| { seenAt: number; tries: number; typedAt: number; spent?: true };

const isParkStopped = (l: LoopLaunch): l is ParkStopped =>
	l.parkStopped !== undefined &&
	l.jobId !== null &&
	l.block !== undefined &&
	l.block.lockout === undefined;

function isWokenIdle(l: ParkStopped, launches: LoopLaunch[], seen: Tick) {
	const { agents, io } = seen;
	if (!agents?.some((a) => a.id === l.jobId && !isTerminalAgent(a)))
		return false;
	const resumedByLoop = launches.some(
		(x) => x !== l && x.jobId === l.jobId && x.launchedAt > l.parkStopped,
	);
	return (
		!resumedByLoop && !hasJobEnded(l, io) && io.jobStateOf(l)?.tempo === "idle"
	);
}

const lastAt = (rec: WokenPark) =>
	"typedAt" in rec ? rec.typedAt : rec.seenAt;

function dropRecord(l: LoopLaunch): LoopLaunch {
	if (l.wokenPark === undefined) return l;
	const { wokenPark: _, ...rest } = l;
	return rest;
}

function giveUp(l: ParkStopped, rec: WokenPark, { io }: Tick): LoopLaunch {
	if ("spent" in rec) return l;
	const unlabelled = io.labelParked(l);
	const kept = unlabelled.map((u) => `; not labelled #${u.n}: ${u.why}`);
	io.log(
		`stopped typing into ${launchName(l)}, woken from its ${l.block.cause} park and still idle after ${rec.tries} typed resumes: labelled parked again${kept.join("")}`,
	);
	return { ...l, wokenPark: { ...rec, typedAt: lastAt(rec), spent: true } };
}

function typeParkPrompt(l: ParkStopped, rec: WokenPark, seen: Tick) {
	const { io } = seen;
	const failed = io.type(l, parkedPromptOf(l.block.cause));
	const tried = { seenAt: rec.seenAt, tries: rec.tries + 1, typedAt: seen.now };
	const line = `${failed ? "could not resume" : "resumed"} ${launchName(l)}, woken from its ${l.block.cause} park of ${iso(l.parkStopped)} and idle with no prompt since ${iso(rec.seenAt)}, by typing into the live session, try ${tried.tries}${failed ? `: ${failed}` : ""}`;
	io.log(line);
	if (!failed) io.comment(l, buildLoopComment(`${line}.`));
	return { ...l, wokenPark: tried };
}

function judgeWoken(
	l: ParkStopped,
	mode: "away" | "normal",
	seen: Tick,
): LoopLaunch {
	const was = l.wokenPark;
	const since = was && "typedAt" in was ? was.typedAt : l.parkStopped;
	const turned = seen.io.hasTurnedSince(l, since);
	if (turned === null) return l;
	if (turned) return dropRecord(l);
	const rec: WokenPark = was ?? { seenAt: seen.now, tries: 0 };
	const act = blockAct(
		{ cause: "RESUMED_IDLE", since: lastAt(rec), tries: rec.tries },
		mode,
		seen.now,
	);
	if (act === "resume") return typeParkPrompt(l, rec, seen);
	if (act === "wait") return was ? l : { ...l, wokenPark: rec };
	return giveUp(l, rec, seen);
}

export function actOnWokenParks(
	launches: LoopLaunch[],
	mode: "away" | "normal",
	seen: Tick,
): LoopLaunch[] {
	if (!seen.agents) return launches;
	return launches.map((l) =>
		isParkStopped(l) && isWokenIdle(l, launches, seen)
			? judgeWoken(l, mode, seen)
			: dropRecord(l),
	);
}
