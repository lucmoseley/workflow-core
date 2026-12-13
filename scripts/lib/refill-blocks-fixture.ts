import { COPY_WHY } from "./bg-resume-fake.ts";
import { actOnBlocks, logNetWaits } from "./refill-blocks.js";

export const MIN = 60 * 1000;
export const NOW = Date.parse("2026-10-18T12:00:00Z");

export type Launch = import("./refill-loop.js").LoopLaunch;
export type BlockIo = import("./refill-blocks.js").BlockIo;
export type Agents = import("./refill-blocks.js").Tick["agents"];
export type Outside = import("./refill-outside.js").Outside;
export type ReapedJob = import("./reaped-jobs.js").ReapedJob;

export type JobState = ReturnType<BlockIo["jobStateOf"]>;
type SwapHold = import("./admission.js").SwapHold;
type StopFailure = Extract<
	import("./claude-stop.js").StopOutcome,
	{ ok: false }
>;

export const NO_HOLD: SwapHold = { held: false };
export const SWAP_HELD: SwapHold = {
	held: true,
	swapFreeMb: 300,
	swapTotalMb: 2048,
	availableMb: 1900,
};

export const buildStopFailure = (
	why: string,
	over: Partial<StopFailure> = {},
): StopFailure => ({
	ok: false,
	why,
	said: null,
	timedOut: false,
	noJob: false,
	...over,
});

export function buildRecord(over: Partial<Launch> = {}): Launch {
	return {
		root: "/home/u/design-vault",
		issues: [42],
		prompt: "/implement 42",
		seat: "/home/u/.claude3",
		jobId: "job42",
		launchedAt: NOW - 10 * MIN,
		finishedAt: null,
		...over,
	};
}

export const buildAgent = (id: string, state: string) => ({
	sessionId: `s-${id}`,
	id,
	kind: "background",
	state,
});

export function fakeIo(over: Partial<BlockIo> = {}) {
	const calls: string[] = [];
	const started: Launch[] = [];
	let outside: Outside[] = [];
	const reaped: ReapedJob[] = [];
	let read: string[] = [];
	const io: BlockIo = {
		stop: (_, id) => {
			calls.push(`stop ${id}`);
			return { ok: true, said: "" };
		},
		type: (l) => {
			calls.push(`type ${l.jobId}`);
			return null;
		},
		resumeTargetOf: () => ({ sessionId: "s", cwd: "/" }),
		adoptResumed: () => null,
		resumeStopped: (l) => {
			calls.push(`resume ${l.jobId}`);
			return {
				failed: null,
				jobId: `${l.jobId}-copy`,
				sessionId: "s",
				copy: true,
				why: COPY_WHY,
			};
		},
		moveSession: (l, target, _prompt, moved) => {
			const key = target.keyVar ? ` key=${target.keyVar}` : "";
			calls.push(
				`move ${l.jobId} ${l.seat} ${target.seat}${key} ${moved.sessionId}`,
			);
			return {
				failed: null,
				jobId: l.jobId,
				sessionId: moved.sessionId,
				copy: false,
			};
		},
		removeJobRecord: (seat) => {
			calls.push(`rm on ${seat}`);
			return null;
		},
		retireJob: (seat, sessionId) => {
			calls.push(`retire ${sessionId} on ${seat}`);
			return null;
		},
		findParkTranscript: () => null,
		readMainChain: () => null,
		jobStateOf: () => ({ state: "working" }),
		writeLedgerHold: (l, until) => {
			calls.push(`ledger ${l.jobId} ${until}`);
			return true;
		},
		holdLockedOut: (l, { refusal }) => {
			calls.push(`hold ${l.jobId} ${refusal}`);
			return { hold: { id: "probe", issue: 77 } };
		},
		readTimeline: () => [],
		idleSince: () => null,
		syntheticStopOf: () => null,
		hasTurnedSince: () => false,
		hasRepliedSince: () => false,
		labelParked: () => [],
		recordParked: (sid, ns) => {
			calls.push(`record ${sid} ${ns.join(",")}`);
			return null;
		},
		readJobCwd: () => null,
		readParkMarkersOrNull: () => [],
		unparkSession: () => null,
		comment: (_, body) => calls.push(`comment ${body}`),
		postHandOff: (_root, args) => {
			calls.push(`hand-off ${args[args.indexOf("--job") + 1]}`);
			return { failed: null, out: "" };
		},
		release: () => true,
		readActsBefore: () => ({}),
		progressOf: () => ({}),
		log: (line) => calls.push(`log ${line}`),
		admitResume: () => {
			calls.push("re-read");
			return null;
		},
		stagger: () => calls.push("stagger"),
		writeLaunch: (l) => {
			started.push(l);
		},
		resumeOwnId: (l, prompt, target) => io.resumeStopped(l, prompt, target),
		probeNetwork: () => {
			calls.push("probe");
			return null;
		},
		isResumedSinceStop: () => false,
		hasFounderTypedSinceStop: () => false,
		readOutside: () => outside,
		writeOutside: (records) => {
			outside = records;
		},
		readReaped: () => ({ jobs: reaped, read }),
		writeReapedRead: (keys) => {
			read = keys;
		},
		...over,
	};
	return { io, calls, started, reaped };
}

export const logs = (calls: string[]) =>
	calls.filter((c) => c.startsWith("log ")).map((c) => c.slice(4));

export function blocks(
	launches: Launch[],
	agents: Agents,
	mode: "away" | "normal",
	{
		now = NOW,
		io: over = {},
		barred,
	}: { now?: number; io?: Partial<BlockIo>; barred?: boolean } = {},
) {
	const { io, calls } = fakeIo(over);
	const seen = {
		agents,
		now,
		io,
		swapHold: NO_HOLD,
		...(barred ? { barred } : {}),
	};
	const out = actOnBlocks(launches, mode, seen);
	logNetWaits(seen);
	return { out, calls };
}
