const fs = require("node:fs");
const path = require("node:path");
const { caught } = require("./caught.js");
const { storeDir } = require("./chrome-child-store.js");
const { monotonicMs } = require("./clock.js");
const { envNumber } = require("./env-number.mts");
const { pidLock } = require("./pid-lock.js");
const { QUEUE_POLL_MS } = require("./queue-poll.js");
const {
	buildWindowsShortText,
	buildWindowsUnreadNote,
	readWindowsMemory,
	windowsShortfall,
} = require("./windows-memory.js");

// measured: 97% of 1,644 Windows shortages had ended by 5 minutes and 99% by 10, #8541
const TURN_WAIT_MS = 5 * 60 * 1000; // ruling:R8541-2

const turnFile = () => path.join(storeDir(), "running.lock");

// one at once: a 3-page child's measured ~750 MB fills Windows' ~930 MB of median headroom, #8541
function chromeTurn() {
	fs.mkdirSync(storeDir(), { recursive: true, mode: 0o700 });
	return pidLock(turnFile(), "claude-child.js"); // ruling:R8541-1
}

/** @typedef {Pick<ReturnType<typeof pidLock>, "acquire" | "holder" | "release">} Turn */

/** @param {Turn} turn */
function describeHolder(turn) {
	const pid = turn.holder();
	return `another Chrome child has this machine's one turn${pid === null ? "" : ` (launcher pid ${pid})`}`;
}

/** @param {number} ms */
const secs = (ms) => `${Math.round(ms / 1000)} s`;

/** @typedef {import("./windows-memory.js").WindowsRead} WindowsRead */

/**
 * @param {Turn} turn
 * @param {WindowsRead} read
 * @returns {string | null}
 */
function readHold(turn, read) {
	const short = windowsShortfall(read);
	const held = [
		...(turn.acquire() ? [] : [describeHolder(turn)]),
		...(short ? [buildWindowsShortText(short)] : []),
	];
	return held.length > 0 ? held.join("; and ") : null;
}

/**
 * @param {{
 *   turn: Turn,
 *   say: (line: string) => void,
 *   waitMs?: number,
 *   readWindows?: () => WindowsRead,
 *   clock?: () => number,
 *   sleep?: (ms: number) => Promise<unknown>,
 * }} options
 * @returns {Promise<{ok: true, notes: string[]} | {ok: false, why: string}>}
 */
async function waitForChromeTurn({
	turn,
	say,
	waitMs = envNumber("WFC_CHROME_TURN_WAIT_MS", TURN_WAIT_MS),
	readWindows = readWindowsMemory,
	clock = monotonicMs,
	sleep = (ms) => new Promise((done) => setTimeout(done, ms)),
}) {
	const started = clock();
	/** @type {string[]} */
	const notes = [];
	let read = readWindows();
	let held = readHold(turn, read);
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
		held = readHold(turn, read);
	}
	if (firstHeld !== null)
		notes.push(`waited ${secs(clock() - started)} to launch: ${firstHeld}.`);
	const unread = buildWindowsUnreadNote(read, "this Chrome child is");
	if (unread !== null) notes.push(`${unread}.`);
	return { ok: true, notes };
}

/**
 * @param {(line: string) => void} say
 * @returns {ReturnType<typeof waitForChromeTurn>}
 */
async function takeChromeTurn(say) {
	try {
		const turn = chromeTurn();
		process.on("exit", () => turn.release());
		return await waitForChromeTurn({ turn, say });
	} catch (e) {
		return {
			ok: false,
			why: `could not take this machine's Chrome turn (${caught(e).message}).`,
		};
	}
}

module.exports = { takeChromeTurn, waitForChromeTurn };
