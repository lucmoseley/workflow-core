import path from "node:path";
import { writeFileAtomic } from "./atomic-write.js";
import { caught } from "./caught.js";
import { spawnRaw } from "./child-spawn.js";
import { readText } from "./file-read.js";
import { budgetMs } from "./hook-deadline.js";
import { asObject, isStringOrNull } from "./json-shape.mts";
import { markersDir } from "./marker-root.js";
import { sleepSync } from "./sleep-sync.mts";
import { powershellBin, toWin } from "./windows-host.js";

// guess: about seven times the measured 0.75 s read, #8188
const READ_TIMEOUT_MS = 5000;
// measured: 13 processes gone 2 s after each window's WM_CLOSE, #8188
const QUIT_WAIT_MS = 10_000;
// guess: twice a second, #8188
const POLL_MS = 500;
// measured: a window 4 s after a launch from cold, #8188
const COLD_WAIT_MS = 5000;
// guess: a running Chrome opens its window within a second, #8188
const WARM_WAIT_MS = 1000;
// measured 0.75 s a read at most, doubled, #8188
const READ_RESERVE_MS = 1500;
const SCRIPT = path.join(import.meta.dirname, "..", "chrome-windows.ps1");
const PREFIX = ".chrome-windows-";
const OUTSIDE_DESKTOP =
	"this session runs outside the Windows desktop's session, so it cannot reach Chrome's windows";

interface ChromeWindow {
	hwnd: number;
	title: string;
}
interface ChromeState {
	processes: number;
	windows: ChromeWindow[] | null;
}
interface Why {
	why: string;
}
interface OpenedWindow extends ChromeWindow {
	profile: string | null;
}
interface Launch {
	before: number[] | null;
	profile: string | null;
	child: boolean;
	wasRunning: boolean;
	pending: boolean;
}
interface WindowsMarker {
	startedChrome: boolean;
	launches: Launch[];
	opened: OpenedWindow[];
	handed: number[];
}
type RunScript = (args: string[]) => string;
interface Deps {
	run?: RunScript;
	sleep?: (ms: number) => void;
	quitWaitMs?: number;
}
interface Closed {
	closed: number[];
	notes: string[];
}

function runPowershell(args: string[]): string {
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
			timeout: budgetMs(READ_TIMEOUT_MS),
			killSignal: "SIGKILL",
			stdio: ["ignore", "pipe", "pipe"],
		},
	);
	if (res.error) throw new Error(`powershell: ${res.error.message}`);
	if (res.status !== 0)
		throw new Error(`powershell exited ${res.status}: ${res.stderr.trim()}`);
	return res.stdout;
}

const isWindow = (v: unknown): v is ChromeWindow => {
	const o = asObject(v);
	return (
		o !== null && typeof o.hwnd === "number" && typeof o.title === "string"
	);
};

function callScript(
	args: string[],
	{ run = runPowershell }: Deps = {},
): ChromeState | Why {
	let out: Record<string, unknown> | null;
	try {
		out = asObject(JSON.parse(run(args)));
	} catch (e) {
		return { why: `Chrome's windows could not be read (${caught(e).message})` };
	}
	if (!out || typeof out.processes !== "number")
		return { why: "Chrome's windows could not be read (no process count)" };
	const windows = Array.isArray(out.windows)
		? out.windows.filter(isWindow).map(({ hwnd, title }) => ({ hwnd, title }))
		: [];
	return {
		processes: out.processes,
		windows: out.desktop === true ? windows : null,
	};
}

export const readChromeState = (deps: Deps = {}) => callScript(["list"], deps);

function closeWindows(
	hwnds: number[],
	quit: boolean,
	deps: Deps,
): { open: ChromeWindow[]; processes: number } | Why {
	const { sleep = sleepSync, quitWaitMs = QUIT_WAIT_MS } = deps;
	const want = new Set(hwnds);
	let state =
		hwnds.length > 0
			? callScript(["close", ...hwnds.map(String)], deps)
			: callScript(["list"], deps);
	for (let waited = 0; ; waited += POLL_MS) {
		if ("why" in state) return state;
		if (state.windows === null) return { why: OUTSIDE_DESKTOP };
		const open = state.windows.filter((w) => want.has(w.hwnd));
		const settled = open.length === 0 && (!quit || state.processes === 0);
		if (settled || waited >= quitWaitMs)
			return { open, processes: state.processes };
		sleep(POLL_MS);
		state = callScript(["list"], deps);
	}
}

export function windowsSince(
	before: ChromeState,
	after: ChromeState,
): ChromeWindow[] {
	if (!before.windows || !after.windows) return [];
	const had = new Set(before.windows.map((w) => w.hwnd));
	return after.windows.filter((w) => !had.has(w.hwnd));
}

export function closeOpenedSince(
	before: ChromeState | Why,
	{ only, ...deps }: Deps & { only?: Set<number> } = {},
): Closed {
	if ("why" in before || (!only && before.processes > 0))
		return { closed: [], notes: [] };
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

export function closeKept(
	hwnds: number[],
	startedChrome: boolean,
	deps: Deps = {},
): Closed {
	const now = readChromeState(deps);
	if ("why" in now)
		return { closed: [], notes: [`${now.why}, so no window was closed.`] };
	return closeOwned(hwnds, startedChrome, now, deps);
}

function closeOwned(
	hwnds: number[],
	startedChrome: boolean,
	now: ChromeState,
	deps: Deps,
): Closed {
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
			`${end.open.length} Chrome window(s) it opened did not close: ${end.open.map(windowLabel).join(", ")}.`,
		);
	if (quit && end.processes > 0 && still.size === 0)
		notes.push(quitNote("this run", others, end.processes));
	return { closed: mine.filter((h) => !still.has(h)), notes };
}

export const windowLabel = (w: ChromeWindow & { profile?: string | null }) =>
	`"${w.title}" (${w.profile ? `profile ${w.profile}, ` : ""}window ${w.hwnd})`;

function quitNote(who: string, others: number, processes: number) {
	return others > 0
		? `Chrome, which ${who} started, stays up for ${others} window(s) it did not open; those are not its to close.`
		: `Chrome, which ${who} started, still runs ${processes} process(es) with no window.`;
}

const QUOTED = String.raw`\\?(?:"([^"]*)"|'([^']*)'|([^\s"'\\]+))`;
const CHROME_EXE =
	/chrome\.exe\\?["']?\s+\\?["']?(?:--[\w-]+|https?:\/\/|chrome:\/\/|about:)/i;
const CHILD = /claude-child\.js["']?\s+(chrome|desktop)(?=\s|$)/;
const PROFILE_DIR = new RegExp(`--profile-directory[= ]${QUOTED}`);
const BROWSER_PROFILE = new RegExp(`--browser-profile[= ]${QUOTED}`);
const HAND_OVER = /\s--hand-over(?=\s|$)/;
const CONFIG_DIR = new RegExp(`--config-dir[= ]${QUOTED}`);

const pick = (m: RegExpExecArray | null) =>
	m ? (m[1] ?? m[2] ?? m[3] ?? null) : null;

function launchOf(
	command: string,
	seatProfile: (seat: string) => string | null,
): { profile: string | null; child: boolean } | null {
	if (CHROME_EXE.test(command))
		return { profile: pick(PROFILE_DIR.exec(command)), child: false };
	const child = CHILD.exec(command);
	if (!child) return null;
	if (child[1] === "desktop")
		return { profile: pick(BROWSER_PROFILE.exec(command)), child: true };
	if (HAND_OVER.test(command)) return null;
	const seat = pick(CONFIG_DIR.exec(command));
	return { profile: seat ? seatProfile(seat) : null, child: true };
}

const markerFile = (root: string, sid: string) =>
	path.join(markersDir(root), PREFIX + sid);

const isHwnds = (v: unknown): v is number[] =>
	Array.isArray(v) && v.every((h) => typeof h === "number");

function isLaunch(v: unknown): v is Launch {
	const o = asObject(v);
	return (
		o !== null &&
		(o.before === null || isHwnds(o.before)) &&
		isStringOrNull(o.profile) &&
		typeof o.child === "boolean" &&
		typeof o.wasRunning === "boolean" &&
		typeof o.pending === "boolean"
	);
}

const isOpened = (v: unknown): v is OpenedWindow =>
	isWindow(v) && isStringOrNull(asObject(v)?.profile);

function readMarker(root: string, sid: string): WindowsMarker | null {
	const read = readText(markerFile(root, sid));
	if (read.state !== "read") return null;
	let o: Record<string, unknown> | null;
	try {
		o = asObject(JSON.parse(read.data));
	} catch {
		return null;
	}
	if (
		!o ||
		!Array.isArray(o.launches) ||
		!o.launches.every(isLaunch) ||
		!Array.isArray(o.opened) ||
		!o.opened.every(isOpened) ||
		!isHwnds(o.handed)
	)
		return null;
	return {
		startedChrome: o.startedChrome === true,
		launches: o.launches,
		opened: o.opened,
		handed: o.handed,
	};
}

const writeMarker = (root: string, sid: string, marker: WindowsMarker) =>
	writeFileAtomic(markerFile(root, sid), JSON.stringify(marker));

function freshFor(
	marker: WindowsMarker,
	launch: Launch,
	shown: ChromeWindow[],
): ChromeWindow[] {
	if (launch.before === null || (launch.child && launch.wasRunning)) return [];
	const before = new Set(launch.before);
	const owned = new Set(marker.opened.map((w) => w.hwnd));
	return shown.filter((w) => !before.has(w.hwnd) && !owned.has(w.hwnd));
}

// A cold launch makes a window, so one its own hook missed is still its own.
function claimPending(marker: WindowsMarker, shown: ChromeWindow[]) {
	for (const launch of marker.launches) {
		if (!launch.pending) continue;
		const fresh = freshFor(marker, launch, shown);
		if (fresh.length === 0) continue;
		for (const w of fresh)
			marker.opened.push({ ...w, profile: launch.profile });
		launch.pending = false;
	}
}

export function recordBefore({
	root,
	sid,
	command,
	seatProfile,
	...deps
}: {
	root: string;
	sid: string;
	command: string;
	seatProfile: (seat: string) => string | null;
} & Deps): string | null {
	const launch = launchOf(command, seatProfile);
	if (!launch) return null;
	const state = readChromeState(deps);
	if ("why" in state) return `${state.why}, so this launch is not recorded`;
	const marker = readMarker(root, sid) ?? {
		startedChrome: state.processes === 0,
		launches: [],
		opened: [],
		handed: [],
	};
	marker.launches.push({
		before: state.windows?.map((w) => w.hwnd) ?? null,
		profile: launch.profile,
		child: launch.child,
		wasRunning: state.processes > 0,
		pending: false,
	});
	writeMarker(root, sid, marker);
	return null;
}

const launchWaitMs = (launch: Launch) => {
	if (launch.child) return 0;
	return launch.wasRunning ? WARM_WAIT_MS : COLD_WAIT_MS;
};

function pollFresh(
	marker: WindowsMarker,
	launch: Launch,
	deps: Deps,
): ChromeWindow[] | Why | null {
	const { sleep = sleepSync } = deps;
	const waitMs = launchWaitMs(launch);
	for (let waited = 0; ; waited += POLL_MS) {
		const state = readChromeState(deps);
		if ("why" in state) return state;
		if (!state.windows) return null;
		const fresh = freshFor(marker, launch, state.windows);
		const outOfTime = budgetMs(READ_RESERVE_MS) < READ_RESERVE_MS;
		if (fresh.length > 0 || waited >= waitMs || outOfTime) return fresh;
		sleep(POLL_MS);
	}
}

export function recordAfter({
	root,
	sid,
	command,
	...deps
}: { root: string; sid: string; command: string } & Deps): string | null {
	if (!launchOf(command, () => null)) return null;
	const marker = readMarker(root, sid);
	const launch = marker?.launches.at(-1);
	if (!marker || !launch) return null;
	const fresh = pollFresh(marker, launch, deps);
	if (fresh === null) return null;
	if ("why" in fresh)
		return `${fresh.why}, so this launch's windows are not claimed`;
	for (const w of fresh) marker.opened.push({ ...w, profile: launch.profile });
	launch.pending = launchWaitMs(launch) === COLD_WAIT_MS && fresh.length === 0;
	writeMarker(root, sid, marker);
	return null;
}

interface Leftovers {
	left: OpenedWindow[];
	chromeLeft: number;
	blind: boolean;
}

export function readLeftovers({
	root,
	sid,
	message = "",
	...deps
}: { root: string; sid: string; message?: string } & Deps):
	| Leftovers
	| Why
	| null {
	const marker = readMarker(root, sid);
	if (!marker) return null;
	const state = readChromeState(deps);
	if ("why" in state) return state;
	if (state.windows === null)
		return {
			left: [],
			chromeLeft: marker.startedChrome ? state.processes : 0,
			blind: true,
		};
	claimPending(marker, state.windows);
	const titles = new Map(state.windows.map((w) => [w.hwnd, w.title]));
	const open = marker.opened.flatMap((w) => {
		const title = titles.get(w.hwnd);
		return title === undefined ? [] : [{ ...w, title }];
	});
	const handed = new Set(marker.handed);
	for (const w of open) if (namesWindow(message, w.title)) handed.add(w.hwnd);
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

export function closeSessionWindows({
	root,
	sid,
	...deps
}: { root: string; sid: string } & Deps):
	| {
			closed: OpenedWindow[];
			open: OpenedWindow[];
			processes: number;
			note: string | null;
	  }
	| Why {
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
	if (state.windows === null) return { why: OUTSIDE_DESKTOP };
	claimPending(marker, state.windows);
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
				? quitNote("this session", others, end.processes)
				: null,
	};
}

const CHROME_SUFFIX = " - Google Chrome";

function namesWindow(message: string, title: string) {
	const page = title.endsWith(CHROME_SUFFIX)
		? title.slice(0, -CHROME_SUFFIX.length)
		: title;
	return page !== "" && message.includes(page);
}
