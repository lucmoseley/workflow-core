import path from "node:path";
import { parseFlag } from "./argv-flag.mts";
import { writeFileAtomic } from "./atomic-write.js";
import { caught } from "./caught.js";
import { spawnRaw } from "./child-spawn.js";
import {
	forgetChildWindow,
	forgetGone,
	isInProfile,
	isPossiblySameProfile,
	judgeChildWindows,
	listChildWindows,
	listEndedWithTabs,
	listStrandedTabs,
	recordChildWindow,
	type ShownChildWindow,
	type StrandedTabs,
} from "./chrome-child-windows.mts";
import { inDesktopSession } from "./desktop-session.mts";
import { readText } from "./file-read.js";
import { expandShellHome, homeDir } from "./home-path.js";
import { budgetMs } from "./hook-deadline.js";
import { asObject, isStringOrNull } from "./json-shape.mts";
import { markersDir } from "./marker-root.js";
import { parseCommandNaming } from "./shell-parse.js";
import { sleepSync } from "./sleep-sync.mts";
import { toWin } from "./windows-host.js";

// guess: the relay's measured 5.3 s on a paging machine, near fourfold, #8302
const READ_TIMEOUT_MS = 20_000;
// measured: 13 processes gone 2 s after each window's WM_CLOSE, #8188
const QUIT_WAIT_MS = 10_000;
// guess: twice a second, #8188
const POLL_MS = 500;
// measured: a window 4 s after a launch from cold, #8188
const COLD_WAIT_MS = 5000;
// guess: a running Chrome opens its window within a second, #8188
const WARM_WAIT_MS = 1000;
// guess: a direct read's measured 0.75 s, doubled, for powershell's start and the relay's teardown, #8190
const READ_RESERVE_MS = 1500;
const SCRIPT = path.join(import.meta.dirname, "..", "chrome-windows.ps1");
const PREFIX = ".chrome-windows-";

export interface ChromeWindow {
	hwnd: number;
	title: string;
	app?: string;
}
export interface ChromeState {
	processes: number;
	windows: ChromeWindow[];
}
interface Why {
	why: string;
}
interface OpenedWindow extends ChromeWindow {
	profile: string | null;
}
interface Launch {
	before: number[];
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
	now?: () => number;
	quitWaitMs?: number;
}
interface Closed {
	closed: number[];
	notes: string[];
}

export function runChromeScript(args: string[]): string {
	if (process.env.VITEST && !process.env.WFC_POWERSHELL)
		throw new Error("no powershell.exe under test");
	const timeout = budgetMs(READ_TIMEOUT_MS);
	const launch = inDesktopSession(
		[
			"powershell.exe",
			"-NoProfile",
			"-NonInteractive",
			"-ExecutionPolicy",
			"Bypass",
			"-File",
			toWin(SCRIPT),
			...args,
		],
		{ relayMs: Math.max(1, timeout - READ_RESERVE_MS) },
	);
	const res = spawnRaw(launch.bin, launch.args, {
		timeout,
		killSignal: "SIGKILL",
		stdio: ["ignore", "pipe", "pipe"],
	});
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
	{ run = runChromeScript }: Deps = {},
): ChromeState | Why {
	let out: Record<string, unknown> | null;
	try {
		out = asObject(JSON.parse(run(args)));
	} catch (e) {
		return { why: `Chrome's windows could not be read (${caught(e).message})` };
	}
	if (!out || typeof out.processes !== "number" || !Array.isArray(out.windows))
		return {
			why: "Chrome's windows could not be read (no process count or window list)",
		};
	return {
		processes: out.processes,
		windows: out.windows.filter(isWindow).map(({ hwnd, title, app }) => ({
			hwnd,
			title,
			...(typeof app === "string" ? { app } : {}),
		})),
	};
}

function stopwatch({ now = () => performance.now() }: Deps): () => number {
	const start = now();
	return () => now() - start;
}

export const readChromeState = (deps: Deps = {}) => callScript(["list"], deps);

function closeWindows(
	hwnds: number[],
	quit: boolean,
	deps: Deps,
): { open: ChromeWindow[]; processes: number } | Why {
	const { sleep = sleepSync, quitWaitMs = QUIT_WAIT_MS } = deps;
	const want = new Set(hwnds);
	const waited = stopwatch(deps);
	let state =
		hwnds.length > 0
			? callScript(["close", ...hwnds.map(String)], deps)
			: callScript(["list"], deps);
	while (true) {
		if ("why" in state) return state;
		const open = state.windows.filter((w) => want.has(w.hwnd));
		const settled = open.length === 0 && (!quit || state.processes === 0);
		if (settled || waited() >= quitWaitMs)
			return { open, processes: state.processes };
		sleep(POLL_MS);
		state = callScript(["list"], deps);
	}
}

function windowsSince(before: ChromeState, after: ChromeState): ChromeWindow[] {
	const had = new Set(before.windows.map((w) => w.hwnd));
	return after.windows.filter((w) => !had.has(w.hwnd));
}

function childWindowsSince(
	before: ChromeState,
	after: ChromeState,
	profile: string | null,
): ChromeWindow[] {
	const opened = windowsSince(before, after);
	if (profile === null) return before.processes === 0 ? opened : [];
	return opened.filter((w) => isInProfile(w, profile));
}

const unread = ({ why }: Why): Closed => ({
	closed: [],
	notes: [`${why}, so no window was closed.`],
});

export function trackChildWindows(
	before: ChromeState | Why,
	{
		profile,
		session,
		child,
		...deps
	}: { profile: string | null; session: string | null; child: string } & Deps,
) {
	const startedChrome = !("why" in before) && before.processes === 0;
	let known = before;
	let claimed = false;
	let isClaimDue = false;
	const claimIn = (state: ChromeState) => {
		if ("why" in known) return;
		for (const { hwnd } of childWindowsSince(known, state, profile))
			recordChildWindow({ hwnd, profile, session, startedChrome });
		known = { processes: known.processes, windows: state.windows };
		claimed = true;
		isClaimDue = false;
	};
	return {
		claim() {
			if ("why" in known) return;
			isClaimDue = true;
			const state = readChromeState(deps);
			if (!("why" in state)) claimIn(state);
		},
		passOver() {
			if ("why" in known || isClaimDue) return;
			const state = readChromeState(deps);
			if (!("why" in state)) known = { ...known, windows: state.windows };
		},
		close({
			sawEveryTab,
		}: {
			sawEveryTab: boolean;
		}): Closed & { tabWindows: number[] | undefined } {
			let tabWindows: number[] | undefined;
			const { closed, notes } = closeIdleChildWindows({
				profile,
				self: child,
				session,
				startedChrome,
				onRead: (state) => {
					if (isClaimDue || (!sawEveryTab && !claimed)) claimIn(state);
					tabWindows = state.windows
						.filter((w) => isInProfile(w, profile))
						.map((w) => w.hwnd);
				},
				...deps,
			});
			return {
				closed,
				tabWindows,
				notes:
					"why" in before
						? [`${before.why}, so a window it opened may stay open.`, ...notes]
						: notes,
			};
		},
	};
}

export function closeIdleChildWindows({
	profile = null,
	session,
	self = null,
	startedChrome = false,
	onRead,
	...deps
}: {
	profile?: string | null;
	session?: string | null;
	self?: string | null;
	startedChrome?: boolean;
	onRead?: (state: ChromeState) => void;
} & Deps = {}): Closed {
	const listed = listChildWindows();
	if (listed.length === 0 && !onRead) return { closed: [], notes: [] };
	const state = readChromeState(deps);
	if ("why" in state) return unread(state);
	forgetGone(listed, state);
	onRead?.(state);
	const { blank, paged, used } = judgeChildWindows(
		listChildWindows().filter((w) => isPossiblySameProfile(w.profile, profile)),
		state,
		self,
	);
	const isOwn = (w: ShownChildWindow) =>
		isColdStart(w) && w.session === session;
	const mine = [...blank, ...paged.filter(isOwn)];
	const left = paged.filter((w) => !isOwn(w));
	const kept = [...used, ...left.map(asPaged)];
	const end = closeOwned(
		mine.map((w) => w.hwnd),
		(startedChrome || mine.some(isColdStart)) && kept.length === 0,
		state,
		deps,
	);
	end.closed.forEach(forgetChildWindow);
	return { closed: end.closed, notes: [...kept.map(keptNote), ...end.notes] };
}

const isColdStart = (w: ShownChildWindow) => w.startedChrome;
const isWarmStart = (w: ShownChildWindow) => !w.startedChrome;

const asPaged = (window: ShownChildWindow) => ({
	window,
	why: "it shows a page",
});

const keptNote = ({ window, why }: { window: ShownChildWindow; why: string }) =>
	`Chrome window ${windowLabel(window)}, which a Chrome child opened, stays open: ${why}.`;

export function closeOpenedSince(
	before: ChromeState | Why,
	{ only, ...deps }: Deps & { only: Set<number> },
): Closed {
	if ("why" in before) return unread(before);
	const now = readChromeState(deps);
	if ("why" in now) return unread(now);
	const childHwnds = new Set(listChildWindows().map((w) => w.hwnd));
	const opened = windowsSince(before, now).filter(
		(w) => only.has(w.hwnd) && !childHwnds.has(w.hwnd),
	);
	return closeOwned(
		opened.map((w) => w.hwnd),
		before.processes === 0,
		now,
		deps,
	);
}

function closeOwned(
	hwnds: number[],
	startedChrome: boolean,
	now: ChromeState,
	deps: Deps,
): Closed {
	const shown = now.windows;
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
const LAUNCHER = "claude-child.js";
const PROFILE_DIR = new RegExp(`--profile-directory[= ]${QUOTED}`);

const pick = (m: RegExpExecArray | null) =>
	m ? (m[1] ?? m[2] ?? m[3] ?? null) : null;

function launchOf(
	command: string,
	seatProfile: (seat: string) => string | null,
): { profile: string | null; child: boolean; why?: string } | null {
	if (CHROME_EXE.test(command))
		return { profile: pick(PROFILE_DIR.exec(command)), child: false };
	if (!command.includes(LAUNCHER)) return null;
	const { words, at } = parseCommandNaming(
		command,
		(word) => path.basename(word) === LAUNCHER,
	);
	const [mode, ...flags] = at < 0 ? [] : words.slice(at + 1);
	if (mode === "desktop")
		return {
			profile: parseFlag(flags, "--browser-profile")?.value ?? null,
			child: true,
		};
	if (mode !== "chrome" || flags.includes("--hand-over")) return null;
	const seat = parseFlag(flags, "--config-dir")?.value;
	const dir = seat && expandShellHome(seat, homeDir());
	const profile = dir ? seatProfile(dir) : null;
	return {
		profile,
		child: true,
		...(seat && profile === null
			? {
					why: `no Chrome profile is known for the seat ${seat}, so this launch is recorded without one`,
				}
			: {}),
	};
}

const markerFile = (root: string, sid: string) =>
	path.join(markersDir(root), PREFIX + sid);

const isHwnds = (v: unknown): v is number[] =>
	Array.isArray(v) && v.every((h) => typeof h === "number");

function isLaunch(v: unknown): v is Launch {
	const o = asObject(v);
	return (
		o !== null &&
		isHwnds(o.before) &&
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
	if (launch.child && launch.wasRunning) return [];
	const before = new Set(launch.before);
	const owned = new Set(marker.opened.map((w) => w.hwnd));
	return shown.filter((w) => !before.has(w.hwnd) && !owned.has(w.hwnd));
}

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

const buildMarker = (startedChrome: boolean): WindowsMarker => ({
	startedChrome,
	launches: [],
	opened: [],
	handed: [],
});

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
	const marker = readMarker(root, sid) ?? buildMarker(state.processes === 0);
	marker.launches.push({
		before: state.windows.map((w) => w.hwnd),
		profile: launch.profile,
		child: launch.child,
		wasRunning: state.processes > 0,
		pending: false,
	});
	writeMarker(root, sid, marker);
	return launch.why ?? null;
}

const launchWaitMs = (launch: Launch) => {
	if (launch.child) return 0;
	return launch.wasRunning ? WARM_WAIT_MS : COLD_WAIT_MS;
};

function pollFresh(
	marker: WindowsMarker,
	launch: Launch,
	deps: Deps,
): ChromeWindow[] | Why {
	const { sleep = sleepSync } = deps;
	const waitMs = launchWaitMs(launch);
	const waited = stopwatch(deps);
	while (true) {
		const state = readChromeState(deps);
		if ("why" in state) return state;
		const fresh = freshFor(marker, launch, state.windows);
		const outOfTime = budgetMs(READ_RESERVE_MS) < READ_RESERVE_MS;
		if (fresh.length > 0 || waited() >= waitMs || outOfTime) return fresh;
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
	const cold = launchWaitMs(launch) === COLD_WAIT_MS;
	if ("why" in fresh) {
		launch.pending = cold;
		writeMarker(root, sid, marker);
		return `${fresh.why}, so this launch's windows ${cold ? "are claimed at stop" : "are not claimed"}`;
	}
	for (const w of fresh) marker.opened.push({ ...w, profile: launch.profile });
	launch.pending = cold && fresh.length === 0;
	writeMarker(root, sid, marker);
	return null;
}

interface Leftovers {
	left: OpenedWindow[];
	paged: OpenedWindow[];
	chromeLeft: number;
	stranded: StrandedTabs[];
}

function readSession(root: string, sid: string, deps: Deps) {
	const marker = readMarker(root, sid);
	const listed = listChildWindows();
	if (
		!marker &&
		listEndedWithTabs(sid).length === 0 &&
		!listed.some((w) => w.session === sid)
	)
		return null;
	const state = readChromeState(deps);
	if ("why" in state) return state;
	forgetGone(listed, state);
	if (marker) claimPending(marker, state.windows);
	const { blank, paged, used } = judgeChildWindows(listed, state);
	const usedWindows = used.map(({ window }) => window);
	const running = used.filter((u) => u.isRunning).map(({ window }) => window);
	const settled = new Set([...blank, ...running].map((w) => w.hwnd));
	const titles = new Map(state.windows.map((w) => [w.hwnd, w.title]));
	const opened = (marker?.opened ?? []).flatMap((w) => {
		const title = titles.get(w.hwnd);
		return title === undefined || settled.has(w.hwnd) ? [] : [{ ...w, title }];
	});
	const claimed = new Set(opened.map((w) => w.hwnd));
	return {
		marker,
		state,
		opened,
		blank: blank.filter((w) => w.session === sid),
		paged: paged.filter((w) => w.session === sid && !claimed.has(w.hwnd)),
		used: used.filter(
			({ window }) => window.session === sid && !claimed.has(window.hwnd),
		),
		stranded: listStrandedTabs(sid, [...usedWindows, ...paged]),
	};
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
	const read = readSession(root, sid, deps);
	if (!read || "why" in read) return read;
	const { state, opened, blank, paged, stranded } = read;
	const handed = new Set(read.marker?.handed);
	for (const w of [...opened, ...paged])
		if (namesWindow(message, w.title)) handed.add(w.hwnd);
	const marker = read.marker ?? (handed.size > 0 ? buildMarker(false) : null);
	if (marker) {
		marker.handed = [...handed];
		writeMarker(root, sid, marker);
	}
	const withTabs = new Set(stranded.map(({ window }) => window.hwnd));
	const isUnnamed = (w: ChromeWindow) =>
		!handed.has(w.hwnd) && !withTabs.has(w.hwnd);
	const left = [
		...[...opened, ...paged.filter(isColdStart)].filter(isUnnamed),
		...blank,
	];
	const othersOpen = state.windows.length > left.length;
	return {
		left,
		paged: paged.filter(isWarmStart).filter(isUnnamed),
		chromeLeft:
			marker?.startedChrome && left.length === 0 && !othersOpen
				? state.processes
				: 0,
		stranded,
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
			notes: string[];
	  }
	| Why {
	const read = readSession(root, sid, deps);
	if (!read)
		return {
			closed: [],
			open: [],
			processes: 0,
			notes: ["no Chrome launch of this session is recorded"],
		};
	if ("why" in read) return read;
	const { marker, state, opened, blank, paged, used } = read;
	if (marker) writeMarker(root, sid, marker);
	const mine = [...opened, ...blank, ...paged.filter(isColdStart)];
	const others = state.windows.length - mine.length;
	const startedChrome = marker?.startedChrome === true;
	const end = closeWindows(
		mine.map((w) => w.hwnd),
		startedChrome && others === 0,
		deps,
	);
	if ("why" in end) return end;
	const still = new Set(end.open.map((w) => w.hwnd));
	const closed = mine.filter((w) => !still.has(w.hwnd));
	for (const w of closed) forgetChildWindow(w.hwnd);
	return {
		closed,
		open: mine.filter((w) => still.has(w.hwnd)),
		processes: end.processes,
		notes: [
			...[...used, ...paged.filter(isWarmStart).map(asPaged)].map(keptNote),
			...(startedChrome && end.processes > 0 && still.size === 0
				? [quitNote("this session", others, end.processes)]
				: []),
		],
	};
}

const CHROME_SUFFIX = " - Google Chrome";

function namesWindow(message: string, title: string) {
	const page = title.endsWith(CHROME_SUFFIX)
		? title.slice(0, -CHROME_SUFFIX.length)
		: title;
	return page !== "" && message.includes(page);
}
