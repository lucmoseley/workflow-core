import fs from "node:fs";
import path from "node:path";
import { createFileExclusive } from "./atomic-write.js";
import { caught } from "./caught.js";
import {
	type ChildRecord,
	isLauncherLive,
	isRunning,
	listRecords,
	readRecordsIn,
	storeDir,
	type TabState,
	tabStateOf,
} from "./chrome-child-store.js";
import type { ChromeState, ChromeWindow } from "./chrome-windows.mts";
import { asObject, isStringOrNull } from "./json-shape.mts";
import { writeFd } from "./write-fd.js";

interface ChildWindow {
	hwnd: number;
	profile: string | null;
	session: string | null;
	child?: string;
	startedChrome: boolean;
}
export type ShownChildWindow = ChildWindow & ChromeWindow;
interface Judged {
	blank: ShownChildWindow[];
	paged: ShownChildWindow[];
	used: { window: ShownChildWindow; why: string; isRunning: boolean }[];
}
export interface StrandedTabs {
	child: string;
	window: ShownChildWindow;
}

const WINDOW_FILE = /^\d+\.json$/;

const windowsDir = () => path.join(storeDir(), "windows");
const windowFile = (hwnd: number) => path.join(windowsDir(), `${hwnd}.json`);

function isChildWindow(v: unknown): v is ChildWindow {
	const o = asObject(v);
	return (
		o !== null &&
		typeof o.hwnd === "number" &&
		isStringOrNull(o.profile) &&
		isStringOrNull(o.session) &&
		(o.child === undefined || typeof o.child === "string") &&
		typeof o.startedChrome === "boolean"
	);
}

export const listChildWindows = (): ChildWindow[] =>
	readRecordsIn(windowsDir(), WINDOW_FILE).filter((v): v is ChildWindow => {
		if (isChildWindow(v)) return true;
		writeFd(
			2,
			`chrome-child-windows: ${windowsDir()} holds a record of no window, so its window is never closed: ${JSON.stringify(v)}.\n`,
		);
		return false;
	});

export function recordChildWindow(window: Required<ChildWindow>) {
	fs.mkdirSync(windowsDir(), { recursive: true, mode: 0o700 });
	try {
		createFileExclusive(windowFile(window.hwnd), `${JSON.stringify(window)}\n`);
	} catch (e) {
		if (caught(e).code !== "EEXIST") throw e;
	}
}

export const forgetChildWindow = (hwnd: number) =>
	fs.rmSync(windowFile(hwnd), { force: true });

export const profileApp = (profile: string) =>
	profile === "Default"
		? "Chrome"
		: `Chrome.UserData.${profile.replaceAll(" ", "")}`;

export const isInProfile = (w: ChromeWindow, profile: string | null) =>
	profile === null || w.app === profileApp(profile);

export const isInOwnChrome = ({ app }: ChromeWindow) =>
	app === "Chrome" || app?.startsWith("Chrome.UserData.") === true;

// measured: an emptied window in this machine's English Chrome 158 reads "New tab - Google Chrome", workflow-core#8302
const BLANK_TITLE = /^New tab( - |$)/i;

export const isBlankWindow = (w: ChromeWindow) => BLANK_TITLE.test(w.title);

// measured: a window first seen as it loads reads "Untitled - Google Chrome", workflow-core#8580
const LOADING_TITLE = /^Untitled( - |$)/i;
export const isPaged = (w: ChromeWindow) =>
	!isBlankWindow(w) && !LOADING_TITLE.test(w.title);

export const isPossiblySameProfile = (a: string | null, b: string | null) =>
	a === b || a === null || b === null;

const HOLDS_WINDOW: TabState[] = ["open", "held"];
const MAY_BE_LEFT: TabState[] = ["open", "unknown"];

const isPossiblyTabWindow = (r: ChildRecord, hwnd: number) =>
	r.tabWindows?.includes(hwnd) ?? true;

function whyUsed(w: ShownChildWindow, self: string | null) {
	const users = listRecords().filter((r) =>
		isPossiblySameProfile(r.profile ?? null, w.profile),
	);
	if (users.some((r) => r.sessionId !== self && isRunning(r)))
		return {
			why: "another Chrome child still runs on its profile, and the last to end closes it",
			isRunning: true,
		};
	if (
		users.some(
			(r) =>
				HOLDS_WINDOW.includes(tabStateOf(r)) && isPossiblyTabWindow(r, w.hwnd),
		)
	)
		return {
			why: "a Chrome child's tab is still open on its profile, and the closer of that tab closes it",
			isRunning: false,
		};
	return null;
}

function findShown(w: ChildWindow, state: ChromeState) {
	return state.windows.find(
		(s) => s.hwnd === w.hwnd && isInProfile(s, w.profile),
	);
}

export function forgetGone(
	listedBeforeRead: ChildWindow[],
	state: ChromeState,
) {
	for (const w of listedBeforeRead)
		if (!findShown(w, state)) forgetChildWindow(w.hwnd);
}

export function judgeChildWindows(
	windows: ChildWindow[],
	state: ChromeState,
	self: string | null = null,
): Judged {
	const judged: Judged = { blank: [], paged: [], used: [] };
	for (const w of windows) {
		const shown = findShown(w, state);
		if (!shown) continue;
		const window = { ...w, ...shown };
		const use = whyUsed(window, self);
		if (use !== null) judged.used.push({ window, ...use });
		else if (isBlankWindow(window)) judged.blank.push(window);
		else judged.paged.push(window);
	}
	return judged;
}

export const listStrandedTabs = (
	session: string,
	windows: ShownChildWindow[],
): StrandedTabs[] =>
	listEndedWithTabs(session).flatMap((r) => {
		const window = windows.find(
			(w) =>
				isPossiblySameProfile(w.profile, r.profile ?? null) &&
				isPossiblyTabWindow(r, w.hwnd),
		);
		return window ? [{ child: r.sessionId, window }] : [];
	});

export const listEndedWithTabs = (session: string) =>
	listRecords().filter(
		(r) =>
			r.session === session &&
			MAY_BE_LEFT.includes(tabStateOf(r)) &&
			!isLauncherLive(r),
	);
