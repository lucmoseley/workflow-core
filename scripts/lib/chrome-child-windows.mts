import fs from "node:fs";
import path from "node:path";
import { createFileExclusive } from "./atomic-write.js";
import { caught } from "./caught.js";
import {
	type ChildRecord,
	isLauncherLive,
	readRecordsIn,
	storeDir,
	type TabState,
	tabStateOf,
} from "./chrome-child-store.js";
import type { ChromeState, ChromeWindow } from "./chrome-windows.mts";
import { asObject, isStringOrNull } from "./json-shape.mts";
import { writeFd } from "./write-fd.js";

export interface ChildWindow {
	hwnd: number;
	profile: string | null;
	session: string | null;
	child?: string;
	startedChrome: boolean;
}
export type ShownChildWindow = ChildWindow & ChromeWindow;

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

const MAY_BE_LEFT: TabState[] = ["open", "unknown"];

export function findShown(w: ChildWindow, state: ChromeState) {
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

export const filterEndedWithTabs = (records: ChildRecord[], session: string) =>
	records.filter(
		(r) =>
			r.session === session &&
			MAY_BE_LEFT.includes(tabStateOf(r)) &&
			!isLauncherLive(r),
	);
