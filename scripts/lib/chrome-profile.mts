import fs from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { caught } from "./caught.js";
import { isInOwnChrome } from "./chrome-child-windows.mts";
import {
	type ChromeState,
	type OpenedChrome,
	readChromeState,
	wakeChrome,
} from "./chrome-windows.mts";
import { envNumber } from "./env-number.mts";
import { readText } from "./file-read.js";
import { asObject } from "./json-shape.mts";
import { noop } from "./noop.js";
import { readSeatAccount } from "./seat-account.mts";
import { CHROME_EXE } from "./windows-host.js";

// workflow-core#6128: measured 4-5 s from launch to a paired extension
export const PAIR_WAIT_MS = 5000;

interface WakeDeps {
	usersDir: string;
	chromeExe: string;
	launch: typeof wakeChrome;
	onOpened: (opened: OpenedChrome) => void;
	onLate: () => void;
	readState: () => ChromeState | { why: string };
	pairWait: () => Promise<unknown>;
}

const DEFAULT_DEPS: WakeDeps = {
	usersDir: process.env.BROWSER_GUARD_WINDOWS_USERS || "/mnt/c/Users",
	chromeExe:
		process.env.WFC_CHROME_EXE ||
		(process.env.VITEST ? "/nonexistent/chrome.exe" : CHROME_EXE),
	launch: wakeChrome,
	onOpened: noop,
	onLate: noop,
	readState: readChromeState,
	pairWait: () => sleep(envNumber("WFC_CHROME_PAIR_WAIT_MS", PAIR_WAIT_MS)),
};

function readLocalStates(usersDir: string): string[] | { why: string } {
	let users: string[];
	try {
		users = fs.readdirSync(usersDir);
	} catch (e) {
		return { why: `${usersDir} is unreadable (${caught(e).message})` };
	}
	return users.flatMap((u) => {
		const read = readText(
			path.join(
				usersDir,
				u,
				"AppData/Local/Google/Chrome/User Data/Local State",
			),
		);
		return read.state === "read" ? [read.data] : [];
	});
}

const asciiLower = (s: string) => s.replace(/[A-Z]/g, (c) => c.toLowerCase());

export function readChromeProfiles(
	usersDir: string = DEFAULT_DEPS.usersDir,
): { profiles: Record<string, unknown> } | { why: string } {
	const stores = readLocalStates(usersDir);
	if (!Array.isArray(stores)) return stores;
	const [store] = stores;
	if (store === undefined || stores.length > 1)
		return {
			why: `${stores.length} Chrome Local State files under ${usersDir}, not one`,
		};
	let cache: unknown;
	try {
		cache = asObject(asObject(JSON.parse(store))?.profile)?.info_cache;
	} catch (e) {
		return { why: `Chrome's Local State is unreadable (${caught(e).message})` };
	}
	return { profiles: asObject(cache) ?? {} };
}

export function findChromeProfile(
	email: string,
	usersDir: string = DEFAULT_DEPS.usersDir,
): { profile: string } | { why: string } {
	const read = readChromeProfiles(usersDir);
	if ("why" in read) return read;
	const matches = Object.entries(read.profiles).filter(
		([, v]) =>
			asciiLower(String(asObject(v)?.user_name ?? "")) === asciiLower(email),
	);
	const [match] = matches;
	return match !== undefined && matches.length === 1
		? { profile: match[0] }
		: { why: `${matches.length} Chrome profiles are signed in to ${email}` };
}

export function seatProfile(
	seat: string,
	usersDir: string = DEFAULT_DEPS.usersDir,
): string | null {
	const email = readSeatAccount(seat);
	if (email === null) return null;
	const found = findChromeProfile(email, usersDir);
	return "why" in found ? null : found.profile;
}

const woken = new Map<string, Promise<string | null>>();

export function wakeChromeProfile(
	seat: string,
	over: Partial<WakeDeps> = {},
): Promise<string | null> {
	const memo = woken.get(seat);
	if (memo !== undefined) return memo;
	const why = wakeOnce(seat, { ...DEFAULT_DEPS, ...over });
	woken.set(seat, why);
	return why;
}

async function wakeOnce(seat: string, deps: WakeDeps): Promise<string | null> {
	if (!fs.existsSync(deps.chromeExe)) return null;
	const email = readSeatAccount(seat);
	if (email === null) return `${seat} names no claude.ai account`;
	const found = findChromeProfile(email, deps.usersDir);
	if ("why" in found) return found.why;
	const launched = deps.launch({ exe: deps.chromeExe, profile: found.profile });
	if (launched !== "windowless") {
		if ("why" in launched) {
			if (launched.mayOpenLate) deps.onLate();
			return launched.why;
		}
		deps.onOpened(launched);
	}
	await deps.pairWait();
	const state = deps.readState();
	if ("why" in state) return state.why;
	return state.windows.some(isInOwnChrome)
		? null
		: "Chrome quit again after it was started";
}
