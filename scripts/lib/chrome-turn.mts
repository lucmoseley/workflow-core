import { caught } from "./caught.js";
import { chromeTurnLock, findOrphan } from "./chrome-child-store.js";
import { monotonicMs } from "./clock.js";
import { envNumber } from "./env-number.mts";
import type { pidLock } from "./pid-lock.js";
import { QUEUE_POLL_MS } from "./queue-poll.js";
import {
	buildWindowsShortText,
	buildWindowsUnreadNote,
	readWindowsMemory,
	type WindowsRead,
	windowsShortfall,
} from "./windows-memory.js";

// measured: by 5 minutes 97% of 1,644 Windows shortages and 52% of 894 Chrome children had ended, workflow-core#8541
const TURN_WAIT_MS = 5 * 60 * 1000; // ruling:R8541-2

type Turn = Pick<ReturnType<typeof pidLock>, "acquire" | "holder" | "release">;
type TurnEnd =
	| { ok: true; waited: boolean; notes: string[] }
	| { ok: false; why: string };

interface TurnOptions {
	say: (line: string) => void;
	turn?: Turn;
	waitMs?: number;
	readWindows?: () => WindowsRead;
	clock?: () => number;
	sleep?: (ms: number) => Promise<unknown>;
}

function processTurn(): Turn {
	const turn = chromeTurnLock();
	process.on("exit", () => turn.release());
	return turn;
}

function describeHolder(turn: Turn): string {
	const pid = turn.holder();
	return `another Chrome child has this machine's one turn${pid === null ? "" : ` (launcher pid ${pid})`}`;
}

const secs = (ms: number) => `${Math.round(ms / 1000)} s`;

function tryTurn(turn: Turn, read: WindowsRead): string | null {
	const short = windowsShortfall(read);
	const hasTurn = turn.acquire();
	const orphan = findOrphan();
	const held = [
		...(hasTurn ? [] : [describeHolder(turn)]),
		...(orphan
			? [
					`a Chrome child whose launcher died still runs (pid ${orphan.childPid})`,
				]
			: []),
		...(short ? [buildWindowsShortText(short)] : []),
	];
	return held.length > 0 ? held.join("; and ") : null;
}

async function waitForTurn({
	turn,
	say,
	waitMs = envNumber("WFC_CHROME_TURN_WAIT_MS", TURN_WAIT_MS),
	readWindows = readWindowsMemory,
	clock = monotonicMs,
	sleep = (ms) => new Promise((done) => setTimeout(done, ms)),
}: TurnOptions & { turn: Turn }): Promise<TurnEnd> {
	const started = clock();
	const notes: string[] = [];
	let read = readWindows();
	let held = tryTurn(turn, read);
	const firstHeld = held;
	if (held !== null) say(`waiting up to ${secs(waitMs)} to launch: ${held}.`);
	while (held !== null) {
		const waited = clock() - started;
		if (waited >= waitMs) {
			turn.release();
			return {
				ok: false,
				why: `no child was launched: after ${secs(waited)}, ${held}. Do other work and run this again later.`,
			};
		}
		await sleep(Math.min(QUEUE_POLL_MS, waitMs - waited));
		read = readWindows();
		held = tryTurn(turn, read);
	}
	if (firstHeld !== null)
		notes.push(`waited ${secs(clock() - started)} to launch: ${firstHeld}.`);
	const unread = buildWindowsUnreadNote(read, "this Chrome child is");
	if (unread !== null) notes.push(`${unread}.`);
	return { ok: true, waited: firstHeld !== null, notes };
}

export async function takeChromeTurn(options: TurnOptions): Promise<TurnEnd> {
	try {
		return await waitForTurn({
			...options,
			turn: options.turn ?? processTurn(),
		});
	} catch (e) {
		return {
			ok: false,
			why: `could not take this machine's Chrome turn (${caught(e).message}).`,
		};
	}
}
