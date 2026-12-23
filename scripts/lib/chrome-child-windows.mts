import fs from "node:fs";
import path from "node:path";
import { createFileExclusive } from "./atomic-write.js";
import { caught } from "./caught.js";
import {
	type ChildRecord,
	isProcessLive,
	listRecords,
	readRecordsIn,
	storeDir,
} from "./chrome-child-store.js";
import type { ChromeState, ChromeWindow } from "./chrome-windows.mts";
import { asObject, isStringOrNull } from "./json-shape.mts";

interface ChildWindow {
	hwnd: number;
	profile: string | null;
	session: string | null;
}
export type ShownChildWindow = ChildWindow & ChromeWindow;
interface Judged {
	blank: ShownChildWindow[];
	paged: ShownChildWindow[];
	used: { window: ShownChildWindow; why: string }[];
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
		isStringOrNull(o.session)
	);
}

export const listChildWindows = (): ChildWindow[] =>
	readRecordsIn(windowsDir(), WINDOW_FILE).filter(isChildWindow);

export function recordChildWindow(window: ChildWindow) {
	fs.mkdirSync(windowsDir(), { recursive: true, mode: 0o700 });
	try {
		createFileExclusive(windowFile(window.hwnd), `${JSON.stringify(window)}\n`);
	} catch (e) {
		if (caught(e).code !== "EEXIST") throw e;
	}
}

export const forgetChildWindow = (hwnd: number) =>
	fs.rmSync(windowFile(hwnd), { force: true });

const profileApp = (profile: string) =>
	profile === "Default"
		? "Chrome"
		: `Chrome.UserData.${profile.replaceAll(" ", "")}`;

export const isInProfile = (w: ChromeWindow, profile: string | null) =>
	profile === null || w.app === profileApp(profile);

// measured: an emptied window in this machine's English Chrome 158 reads "New tab - Google Chrome", #8302
const BLANK_TITLE = /^New tab( - |$)/i;

export const isPossiblySameProfile = (a: string | null, b: string | null) =>
	a === b || a === null || b === null;

const isLauncherLive = (r: ChildRecord) =>
	isProcessLive(r.launcherPid, r.launcherStart);

const isPossiblyTabWindow = (r: ChildRecord, hwnd: number) =>
	r.tabWindows?.includes(hwnd) ?? true;

function whyUsed(w: ShownChildWindow, self: string | null) {
	const users = listRecords().filter((r) =>
		isPossiblySameProfile(r.profile ?? null, w.profile),
	);
	if (
		users.some(
			(r) =>
				r.sessionId !== self &&
				(isLauncherLive(r) || isProcessLive(r.childPid, r.childStart)),
		)
	)
		return "another Chrome child still runs on its profile, and the last to end closes it";
	if (
		users.some(
			(r) =>
				(r.heldTab || (r.tabs ?? []).length > 0) &&
				isPossiblyTabWindow(r, w.hwnd),
		)
	)
		return "a Chrome child's tab is still open on its profile, and the closer of that tab closes it";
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
		const why = whyUsed(window, self);
		if (why !== null) judged.used.push({ window, why });
		else if (BLANK_TITLE.test(window.title)) judged.blank.push(window);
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
			r.heldTab === undefined &&
			r.tabs?.length !== 0 &&
			r.lastReason === undefined &&
			!isLauncherLive(r),
	);
