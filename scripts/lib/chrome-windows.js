const fs = require("node:fs");
const path = require("node:path");
const { writeFileAtomic } = require("./atomic-write.js");
const { caught } = require("./caught.js");
const { spawnRaw } = require("./child-spawn.js");
const { readText } = require("./file-read.js");
const { asObject } = require("./json-shape.mts");
const { markersDir } = require("./marker-root.js");
const { sleepSync } = require("./sleep-sync.mts");
const { powershellBin, toWin } = require("./windows-host.js");

// measured 0.6-0.75 s a call, #8188
const READ_TIMEOUT_MS = 10_000;
// measured: 13 processes gone 2 s after each window's WM_CLOSE, #8188
const QUIT_WAIT_MS = 10_000;
const POLL_MS = 500;
const SCRIPT = path.join(__dirname, "..", "chrome-windows.ps1");
const PREFIX = ".chrome-windows-";

/**
 * @typedef {{hwnd: number, title: string}} ChromeWindow
 * @typedef {{processes: number, windows: ChromeWindow[] | null}} ChromeState
 * @typedef {{hwnd: number, title: string, profile: string | null}} OpenedWindow
 * @typedef {{before: number[] | null, profile: string | null,
 *   claimed: boolean}} Launch
 * @typedef {{startedChrome: boolean, launches: Launch[],
 *   opened: OpenedWindow[], handed: number[]}} WindowsMarker
 * @typedef {(args: string[]) => string} RunScript
 * @typedef {{run?: RunScript, sleep?: (ms: number) => void,
 *   quitWaitMs?: number}} Deps
 */

/** @type {RunScript} */
function runPowershell(args) {
	if (process.env.VITEST && !process.env.WFC_POWERSHELL)
		throw new Error("no powershell.exe under test");
	const res = spawnRaw(
		powershellBin(),
		[
			"-NoProfile",
			"-NonInteractive",
			"-ExecutionPolicy",
			"Bypass",
			"-File",
			toWin(SCRIPT),
			...args,
		],
		{
			timeout: READ_TIMEOUT_MS,
			killSignal: "SIGKILL",
			stdio: ["ignore", "pipe", "pipe"],
		},
	);
	if (res.error) throw new Error(`powershell: ${res.error.message}`);
	if (res.status !== 0)
		throw new Error(`powershell exited ${res.status}: ${res.stderr.trim()}`);
	return res.stdout;
}

/**
 * @param {unknown} v
 * @returns {ChromeWindow[] | null}
 */
function asWindows(v) {
	if (!Array.isArray(v)) return null;
	return v.flatMap((w) => {
		const o = asObject(w);
		return o && typeof o.hwnd === "number" && typeof o.title === "string"
			? [{ hwnd: o.hwnd, title: o.title }]
			: [];
	});
}

/**
 * @param {string[]} args
 * @param {Deps} deps
 * @returns {ChromeState & {posted: number[]} | {why: string}}
 */
function callScript(args, { run = runPowershell } = {}) {
	let out;
	try {
		out = asObject(JSON.parse(run(args)));
	} catch (e) {
		return { why: `Chrome's windows could not be read (${caught(e).message})` };
	}
	if (!out || typeof out.processes !== "number")
		return { why: "Chrome's windows could not be read (no process count)" };
	return {
		processes: out.processes,
		windows: out.desktop === true ? (asWindows(out.windows) ?? []) : null,
		posted: Array.isArray(out.posted)
			? out.posted.filter((h) => typeof h === "number")
			: [],
	};
}

/**
 * @param {Deps} [deps]
 * @returns {ChromeState | {why: string}}
 */
function readChromeState(deps = {}) {
	const read = callScript(["list"], deps);
	return "why" in read
		? read
		: { processes: read.processes, windows: read.windows };
}

/**
 * Closes each window by WM_CLOSE, never by a process kill, and waits for them to go;
 * with quit, it also waits for Chrome's last process to end.
 * @param {number[]} hwnds
 * @param {boolean} quit
 * @param {Deps} [deps]
 * @returns {{open: ChromeWindow[], processes: number} | {why: string}}
 */
function closeWindows(hwnds, quit, deps = {}) {
	const { sleep = sleepSync, quitWaitMs = QUIT_WAIT_MS } = deps;
	let state =
		hwnds.length > 0
			? callScript(["close", ...hwnds.map(String)], deps)
			: callScript(["list"], deps);
	for (let waited = 0; ; waited += POLL_MS) {
		if ("why" in state) return state;
		if (state.windows === null)
			return {
				why: "this session runs outside the Windows desktop's session, so it cannot reach Chrome's windows",
			};
		const want = new Set(hwnds);
		const open = state.windows.filter((w) => want.has(w.hwnd));
		const settled = open.length === 0 && (!quit || state.processes === 0);
		if (settled || waited >= quitWaitMs)
			return { open, processes: state.processes };
		sleep(POLL_MS);
		state = callScript(["list"], deps);
	}
}

/**
 * @param {ChromeState} before
 * @param {ChromeState} after
 * @returns {ChromeWindow[]}
 */
function windowsSince(before, after) {
	if (!before.windows || !after.windows) return [];
	const had = new Set(before.windows.map((w) => w.hwnd));
	return after.windows.filter((w) => !had.has(w.hwnd));
}

/**
 * @typedef {{closed: number[], notes: string[]}} Closed
 */

/**
 * Closes what a launch opened since `before`, and quits Chrome where `before` had none running.
 * @param {ChromeState | {why: string}} before
 * @param {Deps & {only?: Set<number>}} [deps] only: the windows the launcher saw itself open
 * @returns {Closed}
 */
function closeOpenedSince(before, { only, ...deps } = {}) {
	if ("why" in before) return { closed: [], notes: [] };
	const now = readChromeState(deps);
	if ("why" in now)
		return { closed: [], notes: [`${now.why}, so no window was closed.`] };
	const opened = windowsSince(before, now).filter(
		(w) => !only || only.has(w.hwnd),
	);
	return closeOwned(
		opened.map((w) => w.hwnd),
		before.processes === 0,
		now,
		deps,
	);
}

/**
 * Closes windows a launcher recorded as its own, and quits Chrome where it started it.
 * @param {number[]} hwnds
 * @param {boolean} startedChrome
 * @param {Deps} [deps]
 * @returns {Closed}
 */
function closeKept(hwnds, startedChrome, deps = {}) {
	const now = readChromeState(deps);
	if ("why" in now)
		return { closed: [], notes: [`${now.why}, so no window was closed.`] };
	return closeOwned(hwnds, startedChrome, now, deps);
}

/**
 * @param {number[]} hwnds
 * @param {boolean} startedChrome
 * @param {ChromeState} now
 * @param {Deps} deps
 * @returns {Closed}
 */
function closeOwned(hwnds, startedChrome, now, deps) {
	const shown = now.windows ?? [];
	const present = new Set(shown.map((w) => w.hwnd));
	const mine = hwnds.filter((h) => present.has(h));
	const others = shown.length - mine.length;
	const quit = startedChrome && now.processes > 0;
	if (mine.length === 0 && !quit) return { closed: [], notes: [] };
	const end = closeWindows(mine, quit && others === 0, deps);
	if ("why" in end)
		return {
			closed: [],
			notes: [`${end.why}; close Chrome's windows by hand.`],
		};
	const still = new Set(end.open.map((w) => w.hwnd));
	const notes = [];
	if (end.open.length > 0)
		notes.push(
			`${end.open.length} Chrome window(s) it opened did not close: ${end.open.map(describe).join(", ")}.`,
		);
	if (quit && end.processes > 0 && still.size === 0)
		notes.push(
			`Chrome, which this run started, still runs ${end.processes} process(es)${others > 0 ? ` for ${others} window(s) it did not open` : ""}.`,
		);
	return { closed: mine.filter((h) => !still.has(h)), notes };
}

/** @param {{hwnd: number, title: string, profile?: string | null}} w */
const describe = (w) =>
	`"${w.title}" (${w.profile ? `profile ${w.profile}, ` : ""}window ${w.hwnd})`;

const QUOTED = String.raw`\\?(?:"([^"]*)"|'([^']*)'|([^\s"'\\]+))`;
const CHROME_EXE =
	/chrome\.exe\\?["']?\s+\\?["']?(?:--[\w-]+|https?:\/\/|chrome:\/\/|about:)/i;
const CHILD = /claude-child\.js["']?\s+(chrome|desktop)(?=\s|$)/;
const PROFILE_DIR = new RegExp(`--profile-directory[= ]${QUOTED}`);
const BROWSER_PROFILE = new RegExp(`--browser-profile[= ]${QUOTED}`);
const CONFIG_DIR = new RegExp(`--config-dir[= ]${QUOTED}`);

/** @param {RegExpExecArray | null} m */
const pick = (m) => (m ? (m[1] ?? m[2] ?? m[3] ?? null) : null);

/**
 * @param {string} command
 * @param {(seat: string) => string | null} seatProfile
 * @returns {{profile: string | null} | null}
 */
function launchOf(command, seatProfile) {
	if (CHROME_EXE.test(command))
		return { profile: pick(PROFILE_DIR.exec(command)) };
	const child = CHILD.exec(command);
	if (!child) return null;
	if (child[1] === "desktop")
		return { profile: pick(BROWSER_PROFILE.exec(command)) };
	const seat = pick(CONFIG_DIR.exec(command));
	return { profile: seat ? seatProfile(seat) : null };
}

/**
 * @param {string} root
 * @param {string} sid
 */
const markerFile = (root, sid) => path.join(markersDir(root), PREFIX + sid);

/**
 * @param {string} root
 * @param {string} sid
 * @returns {WindowsMarker | null}
 */
function readMarker(root, sid) {
	const read = readText(markerFile(root, sid));
	if (read.state !== "read") return null;
	try {
		const o = asObject(JSON.parse(read.data));
		if (!o || !Array.isArray(o.launches) || !Array.isArray(o.opened))
			return null;
		return {
			startedChrome: o.startedChrome === true,
			launches: /** @type {Launch[]} */ (o.launches),
			opened: /** @type {OpenedWindow[]} */ (o.opened),
			handed: Array.isArray(o.handed) ? o.handed : [],
		};
	} catch {
		return null;
	}
}

/**
 * @param {string} root
 * @param {string} sid
 * @param {WindowsMarker} marker
 */
function writeMarker(root, sid, marker) {
	writeFileAtomic(markerFile(root, sid), JSON.stringify(marker));
}

/**
 * Gives each launch not yet claimed every Chrome window that appeared after it, newest launch first.
 * @param {WindowsMarker} marker
 * @param {ChromeWindow[]} shown
 */
function claim(marker, shown) {
	const owned = new Set(marker.opened.map((w) => w.hwnd));
	for (const launch of [...marker.launches].reverse()) {
		if (launch.claimed || launch.before === null) continue;
		const before = new Set(launch.before);
		const fresh = shown.filter(
			(w) => !before.has(w.hwnd) && !owned.has(w.hwnd),
		);
		if (fresh.length === 0) continue;
		launch.claimed = true;
		for (const w of fresh) {
			owned.add(w.hwnd);
			marker.opened.push({ ...w, profile: launch.profile });
		}
	}
}

/**
 * @param {{root: string, sid: string, command: string,
 *   seatProfile: (seat: string) => string | null} & Deps} at
 */
function recordBefore({ root, sid, command, seatProfile, ...deps }) {
	const launch = launchOf(command, seatProfile);
	if (!launch) return;
	const state = readChromeState(deps);
	if ("why" in state) return;
	const marker = readMarker(root, sid) ?? {
		startedChrome: false,
		launches: [],
		opened: [],
		handed: [],
	};
	if (marker.launches.length === 0)
		marker.startedChrome = state.processes === 0;
	marker.launches.push({
		before: state.windows?.map((w) => w.hwnd) ?? null,
		profile: launch.profile,
		claimed: false,
	});
	writeMarker(root, sid, marker);
}

/**
 * @param {{root: string, sid: string, command: string} & Deps} at
 */
function recordAfter({ root, sid, command, ...deps }) {
	if (!launchOf(command, () => null)) return;
	const marker = readMarker(root, sid);
	if (!marker) return;
	const state = readChromeState(deps);
	if ("why" in state || !state.windows) return;
	claim(marker, state.windows);
	writeMarker(root, sid, marker);
}

/**
 * @typedef {{left: OpenedWindow[], chromeLeft: number, blind: boolean}} Leftovers
 */

/**
 * What the session's Chrome launches left behind: each window it opened that is
 * still open and not handed over, and, where it started Chrome from nothing,
 * the processes still running once no window of anyone else's remains.
 * @param {{root: string, sid: string, message?: string} & Deps} at
 * @returns {Leftovers | null}
 */
function readLeftovers({ root, sid, message = "", ...deps }) {
	const marker = readMarker(root, sid);
	if (!marker) return null;
	const state = readChromeState(deps);
	if ("why" in state) return null;
	if (state.windows === null)
		return {
			left: [],
			chromeLeft: marker.startedChrome ? state.processes : 0,
			blind: true,
		};
	claim(marker, state.windows);
	const titles = new Map(state.windows.map((w) => [w.hwnd, w.title]));
	const open = marker.opened.flatMap((w) => {
		const title = titles.get(w.hwnd);
		return title === undefined ? [] : [{ ...w, title }];
	});
	const handed = new Set(marker.handed);
	for (const w of open)
		if (w.title !== "" && message.includes(w.title)) handed.add(w.hwnd);
	marker.handed = [...handed];
	writeMarker(root, sid, marker);
	const left = open.filter((w) => !handed.has(w.hwnd));
	const othersOpen = state.windows.length > left.length;
	return {
		left,
		chromeLeft:
			marker.startedChrome && left.length === 0 && !othersOpen
				? state.processes
				: 0,
		blind: false,
	};
}

/**
 * Closes the windows the session opened, and quits Chrome where it started it.
 * @param {{root: string, sid: string} & Deps} at
 * @returns {{closed: OpenedWindow[], open: OpenedWindow[], processes: number,
 *   note: string | null} | {why: string}}
 */
function closeSessionWindows({ root, sid, ...deps }) {
	const marker = readMarker(root, sid);
	if (!marker)
		return {
			closed: [],
			open: [],
			processes: 0,
			note: "no Chrome launch of this session is recorded",
		};
	const state = readChromeState(deps);
	if ("why" in state) return state;
	if (state.windows === null)
		return {
			why: "this session runs outside the Windows desktop's session, so it cannot reach Chrome's windows",
		};
	claim(marker, state.windows);
	writeMarker(root, sid, marker);
	const shown = new Set(state.windows.map((w) => w.hwnd));
	const mine = marker.opened.filter((w) => shown.has(w.hwnd));
	const others = state.windows.length - mine.length;
	const end = closeWindows(
		mine.map((w) => w.hwnd),
		marker.startedChrome && others === 0,
		deps,
	);
	if ("why" in end) return end;
	const still = new Set(end.open.map((w) => w.hwnd));
	return {
		closed: mine.filter((w) => !still.has(w.hwnd)),
		open: mine.filter((w) => still.has(w.hwnd)),
		processes: end.processes,
		note:
			marker.startedChrome && end.processes > 0 && still.size === 0
				? quitNote(others, end.processes)
				: null,
	};
}

/**
 * @param {number} others
 * @param {number} processes
 */
function quitNote(others, processes) {
	return others > 0
		? `Chrome, which this session started, stays up for ${others} window(s) it did not open; those are not this session's to close.`
		: `Chrome, which this session started, still runs ${processes} process(es) with no window.`;
}

/**
 * @param {string} root
 * @param {string} sid
 */
const hasMarker = (root, sid) => fs.existsSync(markerFile(root, sid));

module.exports = {
	closeKept,
	closeOpenedSince,
	closeSessionWindows,
	closeWindows,
	describe,
	hasMarker,
	launchOf,
	readChromeState,
	readLeftovers,
	recordAfter,
	recordBefore,
	windowsSince,
};
