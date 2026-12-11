import { isTerminalAgent } from "./agent-liveness.js";
import { blockAct } from "./block-act.js";
import { buildLoopComment } from "./loop-comment.js";
import { parkedPromptOf } from "./loop-prompts.js";
import {
	iso,
	labelledOf,
	launchName,
	markLabelled,
} from "./refill-block-core.js";
import { hasJobEnded } from "./refill-blocks.js";

type LoopLaunch = import("./refill-loop.js").LoopLaunch;
type BlockedLaunch = import("./refill-blocks.js").BlockedLaunch;
type Tick = import("./refill-blocks.js").Tick;
interface ParkStopped extends BlockedLaunch {
	readonly parkStopped: number;
}

interface Noted {
	readonly seenAt: number;
	readonly tries: 0;
}

interface Typed {
	readonly seenAt: number;
	readonly tries: number;
	readonly typedAt: number;
}

interface Spent extends Typed {
	readonly spent: true;
}

export type WokenPark = Noted | Typed | Spent;

const isParkStopped = (l: LoopLaunch): l is ParkStopped =>
	l.parkStopped !== undefined &&
	l.jobId !== null &&
	l.block !== undefined &&
	l.block.lockout === undefined;

function isWokenIdle(
	l: ParkStopped,
	launches: readonly LoopLaunch[],
	seen: Tick,
): boolean | null {
	const { agents, io } = seen;
	if (!agents?.some((a) => a.id === l.jobId && !isTerminalAgent(a)))
		return false;
	const job = io.jobStateOf(l);
	if (job === null) return null;
	const resumedByLoop = launches.some(
		(x) => x !== l && x.jobId === l.jobId && x.launchedAt > l.parkStopped,
	);
	return !resumedByLoop && !hasJobEnded(l, io) && job.tempo === "idle";
}

const lastAt = (rec: WokenPark): number =>
	"typedAt" in rec ? rec.typedAt : rec.seenAt;

function dropRecord(l: LoopLaunch): LoopLaunch {
	if (l.wokenPark === undefined) return l;
	const { wokenPark: _, ...rest } = l;
	return rest;
}

function giveUp(l: ParkStopped, rec: Typed | Spent, { io }: Tick): LoopLaunch {
	if ("spent" in rec) return l;
	const unlabelled = io.labelParked(l);
	const unmarked = markLabelled(l, labelledOf(l, unlabelled), l.limitParks, io);
	const kept = [
		...unlabelled.map((u) => `; not labelled #${u.n}: ${u.why}`),
		...(unmarked ? [`; no park marker: ${unmarked}`] : []),
	];
	io.log(
		`stopped typing into ${launchName(l)}, woken from its ${l.block.cause} park and still idle after ${rec.tries} typed resumes: labelled parked again${kept.join("")}`,
	);
	return { ...l, wokenPark: { ...rec, spent: true } };
}

function typeParkPrompt(
	l: ParkStopped,
	rec: WokenPark,
	seen: Tick,
): LoopLaunch {
	const { io } = seen;
	const failed = io.type(l, parkedPromptOf(l.block.cause));
	const tried: Typed = {
		seenAt: rec.seenAt,
		tries: rec.tries + 1,
		typedAt: seen.now,
	};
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
	if (act === "handoff-relaunch" && "typedAt" in rec)
		return giveUp(l, rec, seen);
	throw new Error(
		`${launchName(l)}: the resumed-idle rule answered ${act} at try ${rec.tries}`,
	);
}

export function actOnWokenParks(
	launches: readonly LoopLaunch[],
	mode: "away" | "normal",
	seen: Tick,
): LoopLaunch[] {
	if (!seen.agents) return [...launches];
	return launches.map((l) => {
		const woken = isParkStopped(l) && isWokenIdle(l, launches, seen);
		if (woken === null) return l;
		return woken ? judgeWoken(l, mode, seen) : dropRecord(l);
	});
}
