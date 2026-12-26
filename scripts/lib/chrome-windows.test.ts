// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readOwnIdentity } from "./arbiter-proc.js";
import { storeDir, writeRecord } from "./chrome-child-store.js";
import { recordChildWindow } from "./chrome-child-windows.mts";
import {
	closeIdleChildWindows,
	closeOpenedSince,
	closeOpenedWindow,
	closeSessionWindows,
	readLeftovers,
	recordAfter,
	recordBefore,
	recordOpened,
	restampLaunch,
	trackChildWindows,
} from "./chrome-windows.mts";

interface Win {
	hwnd: number;
	title: string;
}

function fakeHost(start: { processes: number; windows: Win[] }) {
	const host = { ...start, calls: [] as string[][], clock: 0 };
	const run = (args: string[]) => {
		host.calls.push(args);
		let posted: number[] = [];
		if (args[0] === "close") {
			const asked = new Set(args.slice(1).map(Number));
			posted = host.windows.filter((w) => asked.has(w.hwnd)).map((w) => w.hwnd);
			host.windows = host.windows.filter((w) => !asked.has(w.hwnd));
			if (host.windows.length === 0) host.processes = 0;
		}
		return JSON.stringify({
			processes: host.processes,
			windows: host.windows,
			posted,
		});
	};
	const tick = (ms: number) => {
		host.clock += ms;
	};
	const now = () => host.clock;
	return { host, tick, deps: { run, sleep: tick, now, quitWaitMs: 0 } };
}

const LAUNCH =
	"node scripts/claude-child.js desktop --config-dir ~/.claude2 --screens 2 --prompt-file p --browser-profile 'Profile 2'";

let root = "";
const sid = "00000000-0000-4000-8000-000000008188";

beforeEach(() => {
	root = fs.mkdtempSync(path.join(os.tmpdir(), "chrome-windows-"));
	vi.stubEnv("CLAUDE_CONFIG_DIR", root);
});

afterEach(() => {
	vi.unstubAllEnvs();
	fs.rmSync(root, { recursive: true, force: true });
});

const noSeat = () => null;

function leftovers(at: Parameters<typeof readLeftovers>[0]) {
	const found = readLeftovers(at);
	if (found && "why" in found) throw new Error(found.why);
	return found;
}

function launchFromCold(
	command: string,
	seatProfile: (seat: string) => string | null = noSeat,
	restored: Win[] = [],
) {
	const { host, deps } = fakeHost({ processes: 0, windows: [] });
	recordBefore({ root, sid, command, seatProfile, ...deps });
	host.processes = 11;
	host.windows = [{ hwnd: 7, title: "Page - Google Chrome" }, ...restored];
	recordAfter({ root, sid, command, ...deps });
	return leftovers({ root, sid, ...deps });
}

describe("#8188: which commands launch Chrome, and in which profile", () => {
	it.each([
		[LAUNCH, "Profile 2"],
		[
			"node scripts/claude-child.js desktop --config-dir ~/.claude2 --screens 2 --prompt-file p --browser-profile 'Profile 1'",
			"Profile 1",
		],
		[
			"node scripts/claude-child.js desktop --config-dir ~/.claude2 --screens 2 --prompt-file p",
			null,
		],
	])("reads %s as a launch in %s", (command, profile) => {
		expect(launchFromCold(command)?.left.map((w) => w.profile)).toEqual([
			profile,
		]);
	});

	it("claims for a Chrome child only a window the child recorded, in its seat's profile, never one Chrome restored (#8580)", () => {
		recordChildWindow({
			hwnd: 7,
			profile: "Profile 1",
			session: SIBLING,
			child: CHILD,
			startedChrome: true,
		});
		const found = launchFromCold(
			CHILD_LAUNCH,
			(seat) => (seat === "/h/.claude3" ? "Profile 1" : null),
			[{ hwnd: 8, title: "Bank - Google Chrome" }],
		);
		expect(found?.left.map((w) => [w.hwnd, w.profile])).toEqual([
			[7, "Profile 1"],
		]);
	});

	it.each([
		'powershell.exe -Command "Get-Process chrome"',
		'node scripts/open-in-chrome.mts --profile "Profile 2" https://example.com',
		"node scripts/claude-child.js chrome-close --sweep",
		"grep -n chrome.exe scripts/lib/windows-host.js",
		"node scripts/claude-child.js chrome --config-dir /h/.claude3 --pages 1 --prompt-file p --hand-over",
		'gh issue comment 5 --body "run node scripts/claude-child.js chrome --config-dir /h/.claude3 --pages 1"',
	])("does not read %s as the session's launch", (command) => {
		expect(launchFromCold(command)).toBeNull();
	});
});

describe("#8188: a session's Chrome windows are recorded and judged at stop", () => {
	it("claims the window a launch opened and names it, by title and profile, until it closes", () => {
		const { host, deps } = fakeHost({ processes: 0, windows: [] });
		recordBefore({ root, sid, command: LAUNCH, seatProfile: noSeat, ...deps });
		host.processes = 11;
		host.windows = [{ hwnd: 7, title: "Example Domain - Google Chrome" }];
		recordAfter({ root, sid, command: LAUNCH, ...deps });
		expect(leftovers({ root, sid, ...deps })).toEqual({
			left: [
				{
					hwnd: 7,
					title: "Example Domain - Google Chrome",
					profile: "Profile 2",
				},
			],
			chromeLeft: 0,
			paged: [],
			stranded: [],
		});
		host.windows = [];
		expect(leftovers({ root, sid, ...deps })?.left).toEqual([]);
	});

	it.each([
		["refused", false],
		["let through", true],
	])(
		"claims no window opened while a launch waited its turn and was then %s (#8541)",
		(_, launched) => {
			const { host, deps } = fakeHost({ processes: 0, windows: [] });
			recordBefore({
				root,
				sid,
				command: LAUNCH,
				seatProfile: noSeat,
				...deps,
			});
			host.processes = 11;
			host.windows = [{ hwnd: 3, title: "Inbox - Google Chrome" }];
			restampLaunch({
				root,
				sid,
				launched,
				state: { processes: host.processes, windows: host.windows },
			});
			recordAfter({ root, sid, command: LAUNCH, ...deps });
			expect(leftovers({ root, sid, ...deps })).toMatchObject({
				left: [],
				chromeLeft: 0,
			});
		},
	);

	it("claims the window of a launch that waited with Chrome still closed (#8541)", () => {
		const { host, deps } = fakeHost({ processes: 0, windows: [] });
		recordBefore({ root, sid, command: LAUNCH, seatProfile: noSeat, ...deps });
		restampLaunch({
			root,
			sid,
			launched: true,
			state: { processes: 0, windows: [] },
		});
		host.processes = 11;
		host.windows = [{ hwnd: 7, title: "Page - Google Chrome" }];
		recordAfter({ root, sid, command: LAUNCH, ...deps });
		expect(leftovers({ root, sid, ...deps })?.left).toMatchObject([
			{ hwnd: 7 },
		]);
	});

	it("gives the reason where Chrome cannot be read, for the hook to log", () => {
		const run = () => {
			throw new Error("bridge down");
		};
		expect(
			recordBefore({ root, sid, command: LAUNCH, seatProfile: noSeat, run }),
		).toContain("bridge down");
	});

	it("claims nothing for a child launched while Chrome already ran, as anyone may open a window in its minutes", () => {
		const child =
			"node scripts/claude-child.js desktop --config-dir ~/.claude2 --screens 2 --prompt-file p --browser-profile 'Profile 1'";
		const founder = { hwnd: 3, title: "Inbox - Google Chrome" };
		const { host, deps } = fakeHost({ processes: 9, windows: [founder] });
		recordBefore({ root, sid, command: child, seatProfile: noSeat, ...deps });
		host.windows = [founder, { hwnd: 6, title: "New - Google Chrome" }];
		recordAfter({ root, sid, command: child, ...deps });
		expect(leftovers({ root, sid, ...deps })?.left).toEqual([]);
	});

	it("passes a window the reply names by title, and keeps it passed", () => {
		const { host, deps } = fakeHost({ processes: 0, windows: [] });
		recordBefore({ root, sid, command: LAUNCH, seatProfile: noSeat, ...deps });
		host.processes = 11;
		host.windows = [{ hwnd: 7, title: "Sign in - Google Chrome" }];
		recordAfter({ root, sid, command: LAUNCH, ...deps });
		const message = `needs input: sign in within "Sign in - Google Chrome".`;
		expect(leftovers({ root, sid, message, ...deps })?.left).toEqual([]);
		expect(
			leftovers({ root, sid, message: "result: done.", ...deps })?.left,
		).toEqual([]);
	});

	it("passes a window the reply names by its page's title, as a hand-over names its tab", () => {
		expect(launchFromCold(LAUNCH)?.left).toHaveLength(1);
		const message = `needs input: act in the tab "Page".`;
		expect(
			leftovers({
				root,
				sid,
				message,
				...fakeHost({
					processes: 11,
					windows: [{ hwnd: 7, title: "Page - Google Chrome" }],
				}).deps,
			})?.left,
		).toEqual([]);
	});

	it("counts Chrome's processes as left where the session started Chrome and no window remains", () => {
		const { host, deps } = fakeHost({ processes: 0, windows: [] });
		recordBefore({ root, sid, command: LAUNCH, seatProfile: noSeat, ...deps });
		host.processes = 4;
		expect(leftovers({ root, sid, ...deps })).toEqual({
			left: [],
			chromeLeft: 4,
			paged: [],
			stranded: [],
		});
		host.windows = [{ hwnd: 5, title: "Founder's own - Google Chrome" }];
		expect(leftovers({ root, sid, ...deps })?.chromeLeft).toBe(0);
	});

	it("reads a reply without a window list as a read failure", () => {
		const { deps } = fakeHost({ processes: 0, windows: [] });
		recordBefore({ root, sid, command: LAUNCH, seatProfile: noSeat, ...deps });
		const run = () => JSON.stringify({ processes: 6 });
		expect(readLeftovers({ root, sid, ...deps, run })).toEqual({
			why: expect.stringContaining("no process count or window list"),
		});
	});

	it("reads nothing for a session that launched nothing", () => {
		const { deps } = fakeHost({ processes: 3, windows: [] });
		recordBefore({ root, sid, command: "ls", seatProfile: noSeat, ...deps });
		expect(leftovers({ root, sid, ...deps })).toBeNull();
	});
});

describe("#8188: the close helper closes only what the session opened", () => {
	it("posts WM_CLOSE to the session's windows alone and reports Chrome staying up for the founder's", () => {
		const founder = { hwnd: 3, title: "Inbox - Google Chrome" };
		const { host, deps } = fakeHost({ processes: 0, windows: [] });
		recordBefore({ root, sid, command: LAUNCH, seatProfile: noSeat, ...deps });
		host.processes = 12;
		host.windows = [{ hwnd: 7, title: "Example Domain - Google Chrome" }];
		recordAfter({ root, sid, command: LAUNCH, ...deps });
		host.windows = [...host.windows, founder];
		const end = closeSessionWindows({ root, sid, ...deps });
		expect(host.calls.filter((c) => c[0] === "close")).toEqual([
			["close", "7"],
		]);
		expect(end).toMatchObject({
			open: [],
			notes: [expect.stringContaining("1 window(s) it did not open")],
		});
		expect(host.windows).toEqual([founder]);
	});

	it("leaves Chrome gone where the session started it and closed its last window", () => {
		const { host, deps } = fakeHost({ processes: 0, windows: [] });
		recordBefore({ root, sid, command: LAUNCH, seatProfile: noSeat, ...deps });
		host.processes = 12;
		host.windows = [
			{ hwnd: 7, title: "a" },
			{ hwnd: 8, title: "b" },
		];
		recordAfter({ root, sid, command: LAUNCH, ...deps });
		const end = closeSessionWindows({ root, sid, ...deps });
		expect(end).toMatchObject({ processes: 0, notes: [] });
		expect("closed" in end && end.closed.map((w) => w.hwnd)).toEqual([7, 8]);
	});
});

describe("#8524: a page the opener opened is the session's to close", () => {
	const founder = { hwnd: 3, title: "Inbox - Google Chrome", app: "Chrome" };
	const buildPage = (hwnd: number) => ({
		hwnd,
		title: `Page ${hwnd} - Google Chrome`,
		app: "Chrome.UserData.Profile2",
	});
	const openPages = (...hwnds: number[]) => {
		for (const hwnd of hwnds)
			recordOpened({
				root,
				sid,
				window: { hwnd, title: "Untitled", profile: "Profile 2" },
				startedChrome: false,
			});
		return fakeHost({
			processes: 9,
			windows: [founder, ...hwnds.map(buildPage)],
		});
	};

	it("names each at stop by the title it shows then", () => {
		const { deps } = openPages(7, 8);
		expect(leftovers({ root, sid, ...deps })?.left).toEqual([
			{ hwnd: 7, title: "Page 7 - Google Chrome", profile: "Profile 2" },
			{ hwnd: 8, title: "Page 8 - Google Chrome", profile: "Profile 2" },
		]);
	});

	it("closes one alone, leaving the page still in use", () => {
		const { host, deps } = openPages(7, 8);
		const end = closeSessionWindows({ root, sid, only: 7, ...deps });
		expect(end).toMatchObject({ closed: [{ hwnd: 7 }], open: [], notes: [] });
		expect(host.windows).toEqual([founder, buildPage(8)]);
	});

	it("closes no window the session did not open, even when named", () => {
		const { host, deps } = openPages(7);
		const end = closeSessionWindows({ root, sid, only: 3, ...deps });
		expect(end).toMatchObject({
			closed: [],
			notes: ["window 3 is not an open window this session opened"],
		});
		expect(host.windows).toEqual([founder, buildPage(7)]);
	});

	it("lets its caller close it, and nothing where the number is another profile's window by then", () => {
		const { host, deps } = openPages(7);
		const buildOpened = (hwnd: number) => ({
			...buildPage(hwnd),
			profile: "Profile 2",
		});
		expect(closeOpenedWindow(buildOpened(3), false, deps).closed).toEqual([]);
		expect(closeOpenedWindow(buildOpened(7), false, deps)).toEqual({
			closed: [7],
			notes: [],
		});
		expect(host.windows).toEqual([founder]);
	});
});

describe("#8188: a launcher closes the windows it saw itself open", () => {
	it("closes only the windows both new since its launch and its own", () => {
		const { host, deps } = fakeHost({
			processes: 2,
			windows: [{ hwnd: 1, title: "old" }],
		});
		const before = { processes: 2, windows: [{ hwnd: 1, title: "old" }] };
		host.windows = [
			{ hwnd: 1, title: "old" },
			{ hwnd: 4, title: "mine" },
			{ hwnd: 5, title: "someone's" },
		];
		const end = closeOpenedSince(before, { ...deps, only: new Set([4]) });
		expect(end).toEqual({ closed: [4], notes: [] });
		expect(host.windows.map((w) => w.hwnd)).toEqual([1, 5]);
	});
});

const CHILD = "00000000-0000-4000-8000-0000000000c1";
const SIBLING = "00000000-0000-4000-8000-0000000000c2";
const blank = {
	hwnd: 4,
	title: "New tab - Google Chrome",
	app: "Chrome.UserData.Profile1",
};
const page = { ...blank, title: "Example Domain - Google Chrome" };
const CHILD_LAUNCH =
	"node scripts/claude-child.js chrome --config-dir /h/.claude3 --pages 1 --prompt-file p";
const RUNNING = { processes: 2, windows: [] };

function writeChild(sessionId: string, live: boolean, over = {}) {
	const me = readOwnIdentity();
	writeRecord({
		sessionId,
		seat: root,
		profile: "Profile 1",
		session: sid,
		launcherPid: me.pid,
		launcherStart: live ? me.procStart : "gone",
		childPid: null,
		childStart: null,
		startedAt: "2026-12-23T10:00:00.000Z",
		attempts: 0,
		...over,
	});
}

type Before = Parameters<typeof trackChildWindows>[0];
const track = (
	before: Before,
	deps: object,
	profile: string | null = "Profile 1",
) =>
	trackChildWindows(before, { profile, session: sid, child: CHILD, ...deps });

function closeAfterOpening(
	before: Before,
	windows: Win[],
	profile: string | null = "Profile 1",
) {
	const { host, deps } = fakeHost({ processes: 12, windows });
	const child = track(before, deps, profile);
	child.claim();
	const { closed, notes } = child.close({ sawEveryTab: true });
	return { host, end: { closed, notes } };
}

describe("#8580: a child closes the window its Chrome was opened with", () => {
	const shutChrome = { processes: 0, windows: [] };
	const untitled = { ...blank, title: "Untitled - Google Chrome" };

	it("closes one first seen before it had its title", () => {
		const { host, deps } = fakeHost({ processes: 9, windows: [untitled] });
		const child = track(shutChrome, deps);
		child.adopt({ window: untitled, startedChrome: true });
		child.settleWake();
		host.windows = [blank];
		expect(child.close({ sawEveryTab: true }).closed).toEqual([4]);
		expect(host.processes).toBe(0);
	});

	it("still reads the windows where that one could not be recorded", () => {
		const { deps } = fakeHost({ processes: 9, windows: [page] });
		const child = track(shutChrome, deps);
		fs.mkdirSync(storeDir(), { recursive: true });
		fs.writeFileSync(path.join(storeDir(), "windows"), "not a directory");
		expect(() =>
			child.adopt({ window: untitled, startedChrome: true }),
		).toThrow();
		expect(child.settleWake()).toMatchObject({ processes: 9 });
	});
});

describe("#8302: a child closes the blank window it left in its seat's profile", () => {
	const founder = { hwnd: 5, title: "Inbox", app: "Chrome" };

	it("closes a blank window new in the seat's profile and leaves Chrome running", () => {
		const { host, end } = closeAfterOpening(RUNNING, [blank, founder]);
		expect(end).toEqual({ closed: [4], notes: [] });
		expect(host.windows).toEqual([founder]);
	});

	it.each<[string, Win & { app?: string }, string | null]>([
		["in another profile", { ...blank, app: "Chrome" }, "Profile 1"],
		["of no readable profile", { hwnd: 4, title: "New tab" }, "Profile 1"],
		["where the seat's profile is unknown", blank, null],
	])("leaves a new window %s, unnamed as no child's", (_, window, profile) => {
		const { host, end } = closeAfterOpening(RUNNING, [window], profile);
		expect(end).toEqual({ closed: [], notes: [] });
		expect(host.windows).toEqual([window]);
	});

	it.each(["Inbox", "New tab ideas"])(
		"leaves its window while it shows the page %s, and says so",
		(title) => {
			const { host, end } = closeAfterOpening(RUNNING, [{ ...blank, title }]);
			expect(end).toEqual({
				closed: [],
				notes: [
					`Chrome window "${title}" (profile Profile 1, window 4), which a Chrome child opened, stays open: it shows a page.`,
				],
			});
			expect(host.windows).toHaveLength(1);
		},
	);

	it("leaves another profile's window, and Chrome, up where the child's launch started Chrome", () => {
		const cold = { processes: 0, windows: [] };
		const { host, end } = closeAfterOpening(cold, [blank, founder]);
		expect(end).toEqual({
			closed: [4],
			notes: [expect.stringContaining("1 window(s) it did not open")],
		});
		expect(host.windows).toEqual([founder]);
	});

	it("closes its window whatever page it shows, and Chrome, where its launch started Chrome", () => {
		const cold = { processes: 0, windows: [] };
		const { host, end } = closeAfterOpening(cold, [page]);
		expect(end).toMatchObject({ closed: [4], notes: [] });
		expect(host.processes).toBe(0);
	});

	it("says so when Chrome it started outlives its windows", () => {
		const { end } = closeAfterOpening({ processes: 0, windows: [] }, []);
		expect(end.notes).toEqual([
			"Chrome, which this run started, still runs 12 process(es) with no window.",
		]);
	});

	it("says so where the windows before the child could not be read", () => {
		const { end } = closeAfterOpening({ why: "boom" }, [blank]);
		expect(end).toEqual({
			closed: [],
			notes: ["boom, so a window it opened may stay open."],
		});
	});

	it("leaves a blank window that was open before the child", () => {
		const { end } = closeAfterOpening({ processes: 2, windows: [blank] }, [
			blank,
		]);
		expect(end).toEqual({ closed: [], notes: [] });
	});

	it("matches the Default profile's windows", () => {
		const window = { ...blank, app: "Chrome" };
		const { end } = closeAfterOpening(RUNNING, [window], "Default");
		expect(end.closed).toEqual([4]);
	});
});

describe("#8515: a child's window belongs to the machine's children, and the last on its profile closes it", () => {
	it("leaves a blank window that came after the child's tab, as someone else's", () => {
		const { host, deps } = fakeHost({ processes: 2, windows: [blank] });
		const child = track(RUNNING, deps);
		child.claim();
		const founder = { ...blank, hwnd: 5 };
		host.windows = [blank, founder];
		expect(child.close({ sawEveryTab: true }).closed).toEqual([4]);
		expect(host.windows).toEqual([founder]);
	});

	it("leaves a blank window that came after the tab of a child cut short", () => {
		const { host, deps } = fakeHost({ processes: 2, windows: [blank] });
		const child = track(RUNNING, deps);
		child.claim();
		host.windows = [blank, { ...blank, hwnd: 5 }];
		expect(child.close({ sawEveryTab: false }).closed).toEqual([4]);
	});

	it("gives the windows of its profile its open tabs may sit in", () => {
		const other = { ...blank, hwnd: 5, app: "Chrome" };
		const { deps } = fakeHost({ processes: 2, windows: [blank, other] });
		const end = track(RUNNING, deps).close({ sawEveryTab: true });
		expect(end.tabWindows).toEqual([4]);
	});

	it("leaves a window that came between the child's last tab closing and its next opening", () => {
		const { host, deps } = fakeHost({ processes: 2, windows: [blank] });
		const child = track(RUNNING, deps);
		child.claim();
		const founder = { ...blank, hwnd: 5 };
		host.windows = [blank, founder];
		child.passOver();
		host.windows = [blank, founder, { ...blank, hwnd: 6 }];
		child.claim();
		expect(child.close({ sawEveryTab: true }).closed).toEqual([4, 6]);
		expect(host.windows).toEqual([founder]);
	});

	it("closes, by a later closer, the window of a child that started Chrome, whatever it shows, and Chrome", () => {
		const { host, deps } = fakeHost({ processes: 9, windows: [page] });
		track({ processes: 0, windows: [] }, deps).claim();
		expect(closeIdleChildWindows({ session: sid, ...deps })).toEqual({
			closed: [4],
			notes: [],
		});
		expect(host.processes).toBe(0);
	});

	it.each([
		["another session's child", SIBLING],
		["the sweep", undefined],
	])(
		"leaves a page's window to its own session, where %s ends last",
		(_, session) => {
			const { host, deps } = fakeHost({ processes: 9, windows: [page] });
			track({ processes: 0, windows: [] }, deps).claim();
			expect(closeIdleChildWindows({ session, ...deps })).toEqual({
				closed: [],
				notes: [expect.stringContaining("it shows a page")],
			});
			expect(host.windows).toEqual([page]);
		},
	);

	it.each([
		["torn", "{"],
		["wrong-shaped", '{"hwnd":5}'],
	])(
		"skips a %s window record, closing the window of a whole one",
		(_, text) => {
			const { deps } = fakeHost({ processes: 2, windows: [blank] });
			track(RUNNING, deps).claim();
			fs.writeFileSync(
				path.join(root, "chrome-children", "windows", "5.json"),
				text,
			);
			expect(closeIdleChildWindows(deps).closed).toEqual([4]);
		},
	);

	it.each<[string, boolean, number[]]>([
		["leaves a window that came while the child opened no tab", true, []],
		["claims, as it ends, the window of a child cut short", false, [4]],
	])("%s", (_, sawEveryTab, closed) => {
		const { deps } = fakeHost({ processes: 2, windows: [blank] });
		expect(track(RUNNING, deps).close({ sawEveryTab }).closed).toEqual(closed);
	});

	it("claims at its end the window it could not read as its tab opened", () => {
		const { deps } = fakeHost({ processes: 2, windows: [blank] });
		let reads = 0;
		const run = (args: string[]) => {
			reads += 1;
			if (reads === 1) throw new Error("paging");
			return deps.run(args);
		};
		const child = track(RUNNING, { ...deps, run });
		child.claim();
		expect(child.close({ sawEveryTab: true }).closed).toEqual([4]);
	});

	it.each<[string, boolean, object, string]>([
		["a sibling runs on its profile", true, {}, "another Chrome child"],
		[
			"a sibling's profile is unknown",
			true,
			{ profile: null },
			"another Chrome child",
		],
		[
			"a dead sibling left a tab",
			false,
			{ tabs: [{ tabId: 8, title: "", url: "" }] },
			"tab is still open",
		],
		[
			"a dead sibling holds a tab for the founder (#8579)",
			false,
			{ heldTab: { tabId: 8, title: "", url: "" } },
			"tab is still open",
		],
	])("leaves its window, saying why, while %s", (_, live, over, why) => {
		writeChild(SIBLING, live, over);
		const { host, end } = closeAfterOpening(RUNNING, [blank]);
		expect(end).toEqual({ closed: [], notes: [expect.stringContaining(why)] });
		expect(host.windows).toEqual([blank]);
	});

	it.each<[string, boolean, object]>([
		["on another profile", true, { profile: "Profile 2" }],
		["killed with its launcher", false, {}],
		[
			"whose open tab sits in another window",
			false,
			{ heldTab: { tabId: 8, title: "", url: "" }, tabWindows: [9] },
		],
	])("closes its window past a sibling %s", (_, live, over) => {
		writeChild(SIBLING, live, over);
		expect(closeAfterOpening(RUNNING, [blank]).end.closed).toEqual([4]);
	});

	it("never takes a window that reuses a closed one's handle for a child's", () => {
		const { host, deps } = fakeHost({ processes: 2, windows: [blank] });
		track(RUNNING, deps).claim();
		host.windows = [];
		closeIdleChildWindows(deps);
		host.windows = [blank];
		expect(closeIdleChildWindows(deps).closed).toEqual([]);
	});

	it("reads no window list where no child's window is recorded", () => {
		const { host, deps } = fakeHost({ processes: 2, windows: [blank] });
		closeIdleChildWindows(deps);
		expect(host.calls).toEqual([]);
	});
});

describe("#8535: the window of a child launched with no session is that child's alone", () => {
	const cold = { processes: 0, windows: [] };
	const openPage = (child: string) => {
		const { host, deps } = fakeHost({ processes: 9, windows: [page] });
		track(cold, { ...deps, session: null, child }).claim();
		return { host, deps };
	};
	const kept = {
		closed: [],
		notes: [expect.stringContaining("it shows a page")],
	};

	it.each<[string, boolean]>([
		["is dead with no tab listed", true],
		["has no record left", false],
	])(
		"stays open, and is named, as another such child ends, where its own child %s",
		(_, hasRecord) => {
			if (hasRecord) writeChild(SIBLING, false, { session: null, tabs: [] });
			const { host, deps } = openPage(SIBLING);
			const ending = track(
				{ processes: 9, windows: [page] },
				{ ...deps, session: null },
			);
			expect(ending.close({ sawEveryTab: true })).toMatchObject(kept);
			expect(host.windows).toEqual([page]);
		},
	);

	it("closes as its own child ends, whatever page it shows, and Chrome with it", () => {
		const { host, deps } = fakeHost({ processes: 9, windows: [page] });
		const child = track(cold, { ...deps, session: null });
		child.claim();
		expect(child.close({ sawEveryTab: true })).toMatchObject({
			closed: [4],
			notes: [],
		});
		expect(host.processes).toBe(0);
	});

	it.each([
		["a named session's closer", { session: sid, self: SIBLING }],
		["the sweep", {}],
	])("stays open past %s", (_, closer) => {
		const { host, deps } = openPage(CHILD);
		expect(closeIdleChildWindows({ ...closer, ...deps })).toEqual(kept);
		expect(host.windows).toEqual([page]);
	});

	it("closes by the sweep once blank", () => {
		const { host, deps } = openPage(CHILD);
		host.windows = [blank];
		expect(closeIdleChildWindows(deps).closed).toEqual([4]);
	});

	it("leaves a named session's page to that session, though the closer is its own child", () => {
		const { deps } = fakeHost({ processes: 9, windows: [page] });
		track(cold, deps).claim();
		expect(
			closeIdleChildWindows({ session: null, self: CHILD, ...deps }),
		).toEqual(kept);
	});

	it.each<[string, Win, object, object]>([
		[
			"closes blank where an older release recorded it with no child id",
			blank,
			{},
			{ closed: [4], notes: [] },
		],
		[
			"stays open on a page where an older release recorded it with no child id",
			page,
			{},
			kept,
		],
		[
			"is skipped where its record's child id is no string",
			blank,
			{ child: 7 },
			{ closed: [], notes: [] },
		],
	])("%s", (_, window, over, end) => {
		const dir = path.join(root, "chrome-children", "windows");
		fs.mkdirSync(dir, { recursive: true });
		fs.writeFileSync(
			path.join(dir, "4.json"),
			JSON.stringify({
				hwnd: 4,
				profile: "Profile 1",
				session: null,
				startedChrome: true,
				...over,
			}),
		);
		const { deps } = fakeHost({ processes: 9, windows: [window] });
		expect(
			closeIdleChildWindows({
				session: null,
				self: CHILD,
				...deps,
			}),
		).toEqual(end);
	});
});

describe("#8515: the desktop child, the stop check and the close command read the children's windows", () => {
	const buildAt = (deps: object) => ({ root, sid, ...deps });
	const exampleTab = {
		tabId: 8,
		title: "Example",
		url: "https://example.com/",
	};

	it("leaves a Chrome child's window to that child where a desktop child saw it open", () => {
		const { host, deps } = fakeHost({ processes: 2, windows: [blank] });
		track(RUNNING, deps).claim();
		const end = closeOpenedSince(RUNNING, { ...deps, only: new Set([4]) });
		expect(end.closed).toEqual([]);
		expect(host.windows).toEqual([blank]);
	});

	it("names a child's blank window, and closes it by command", () => {
		const { host, deps } = fakeHost({ processes: 2, windows: [blank] });
		track(RUNNING, deps).claim();
		expect(leftovers(buildAt(deps))?.left.map((w) => w.hwnd)).toEqual([4]);
		const end = closeSessionWindows(buildAt(deps));
		expect("closed" in end && end.closed.map((w) => w.hwnd)).toEqual([4]);
		expect(host.windows).toEqual([]);
		expect(leftovers(buildAt(deps))).toBeNull();
	});

	it("passes a window a child still uses, which the command leaves and says so", () => {
		const { host, deps } = fakeHost({ processes: 2, windows: [blank] });
		track(RUNNING, deps).claim();
		writeChild(SIBLING, true);
		expect(leftovers(buildAt(deps))).toEqual({
			left: [],
			chromeLeft: 0,
			paged: [],
			stranded: [],
		});
		expect(closeSessionWindows(buildAt(deps))).toMatchObject({
			closed: [],
			notes: [expect.stringContaining("another Chrome child")],
		});
		expect(host.windows).toEqual([blank]);
	});

	it.each<[string, object]>([
		["killed with its launcher", {}],
		["that left a tab", { tabs: [{ tabId: 8, title: "", url: "" }] }],
		[
			"whose closer failed",
			{ tabs: [{ tabId: 8, title: "", url: "" }], lastReason: "no Chrome" },
		],
		["cut off before it saw a page (#8579)", { tabs: [], seen: [] }],
	])("names the child %s, whose page still shows", (_, over) => {
		const { deps } = fakeHost({ processes: 2, windows: [page] });
		track(RUNNING, deps).claim();
		writeChild(CHILD, false, over);
		expect(leftovers(buildAt(deps))).toMatchObject({
			left: [],
			stranded: [{ child: CHILD, window: page }],
		});
	});

	it.each<[string, object]>([
		["closed every page it saw", { tabs: [], seen: [exampleTab] }],
		["had its tabs shut by a close", { tabs: [exampleTab], tabsShut: true }],
		[
			"holds a tab for the founder",
			{ tabs: [exampleTab], heldTab: exampleTab },
		],
	])("names no child that %s (#8579)", (_, over) => {
		const { deps } = fakeHost({ processes: 2, windows: [page] });
		track(RUNNING, deps).claim();
		writeChild(CHILD, false, over);
		expect(leftovers(buildAt(deps))?.stranded).toEqual([]);
	});

	it("names a child's window that shows a page, leaving it to a reply that names it", () => {
		const { host, deps } = fakeHost({ processes: 2, windows: [page] });
		track(RUNNING, deps).claim();
		expect(leftovers(buildAt(deps))).toMatchObject({ left: [], paged: [page] });
		expect(closeSessionWindows(buildAt(deps))).toMatchObject({
			closed: [],
			notes: [expect.stringContaining("it shows a page")],
		});
		expect(host.windows).toEqual([page]);
		const message = "Left open for you: Example Domain";
		expect(leftovers({ ...buildAt(deps), message })?.paged).toEqual([]);
		expect(leftovers(buildAt(deps))?.paged).toEqual([]);
	});

	it("closes by command the window, whatever it shows, of a child that started Chrome", () => {
		const { host, deps } = fakeHost({ processes: 0, windows: [] });
		const at = { root, sid, command: CHILD_LAUNCH, ...deps };
		recordBefore({ ...at, seatProfile: () => "Profile 1" });
		host.processes = 9;
		host.windows = [page];
		track({ processes: 0, windows: [] }, deps).claim();
		recordAfter(at);
		expect(leftovers(buildAt(deps))?.left.map((w) => w.hwnd)).toEqual([4]);
		expect(closeSessionWindows(buildAt(deps))).toMatchObject({
			processes: 0,
			notes: [],
		});
	});

	it("names a window the session started Chrome for, though it holds a tab left for the founder", () => {
		const { host, deps } = fakeHost({ processes: 0, windows: [] });
		const at = { root, sid, command: CHILD_LAUNCH, ...deps };
		recordBefore({ ...at, seatProfile: () => "Profile 1" });
		host.processes = 9;
		host.windows = [page];
		track({ processes: 0, windows: [] }, deps).claim();
		recordAfter(at);
		writeChild(SIBLING, false, {
			heldTab: { tabId: 8, title: "", url: "" },
			tabWindows: [4],
		});
		expect(leftovers(buildAt(deps))?.left.map((w) => w.hwnd)).toEqual([4]);
	});

	it("passes another session's window", () => {
		const { deps } = fakeHost({ processes: 2, windows: [blank] });
		track(RUNNING, deps).claim();
		expect(leftovers({ ...buildAt(deps), sid: SIBLING })).toBeNull();
	});
});

describe("#8515: the launch record reads a child's seat as the shell would", () => {
	const launch = (seat: string) =>
		`node scripts/claude-child.js chrome --config-dir ${seat} --pages 1 --prompt-file p.md`;
	const recordLaunch = (seat: string, profile: string | null) => {
		const { deps } = fakeHost({ processes: 2, windows: [] });
		const seats: string[] = [];
		const why = recordBefore({
			root,
			sid,
			command: launch(seat),
			seatProfile: (dir) => {
				seats.push(dir);
				return profile;
			},
			...deps,
		});
		const marker = path.join(
			root,
			".claude/tmp/markers",
			`.chrome-windows-${sid}`,
		);
		const { launches } = JSON.parse(fs.readFileSync(marker, "utf8"));
		return { why, seats, profile: launches[0].profile };
	};

	it.each([
		"~/.claude2",
		"$HOME/.claude2",
		'"$HOME/.claude2"',
		'"$HOME"/.claude2',
		"/home/me/.claude2",
	])("records the profile of --config-dir %s", (seat) => {
		vi.stubEnv("HOME", "/home/me");
		expect(recordLaunch(seat, "Profile 2")).toEqual({
			why: null,
			seats: ["/home/me/.claude2"],
			profile: "Profile 2",
		});
	});

	it("gives the hook the seat it cannot resolve, to log", () => {
		expect(recordLaunch('"$SEAT"', null)).toMatchObject({
			why: expect.stringContaining("the seat $SEAT"),
			profile: null,
		});
	});
});

describe("#8190: a read from outside the desktop's session takes seconds and may fail", () => {
	it("says the windows of a launch are not claimed where its read fails, and takes the next launch's", () => {
		const { host, deps } = fakeHost({ processes: 0, windows: [] });
		const startLaunch = () =>
			recordBefore({
				root,
				sid,
				command: LAUNCH,
				seatProfile: noSeat,
				...deps,
			});
		startLaunch();
		const run = () => {
			throw new Error("relay gave up");
		};
		expect(recordAfter({ root, sid, command: LAUNCH, ...deps, run })).toContain(
			"so this launch's windows are not claimed",
		);
		startLaunch();
		host.processes = 11;
		host.windows = [{ hwnd: 9, title: "Slow - Google Chrome" }];
		expect(recordAfter({ root, sid, command: LAUNCH, ...deps })).toBeNull();
		expect(leftovers({ root, sid, ...deps })?.left.map((w) => w.hwnd)).toEqual([
			9,
		]);
	});
	it("keeps a page recorded while the stop is reading Chrome", () => {
		const { deps } = fakeHost({
			processes: 2,
			windows: [
				{ hwnd: 7, title: "One" },
				{ hwnd: 8, title: "Two" },
			],
		});
		const record = (hwnd: number, title: string) =>
			recordOpened({
				root,
				sid,
				window: { hwnd, title, profile: "Profile 2" },
				startedChrome: false,
			});
		record(7, "One");
		const run = (args: string[]) => {
			record(8, "Two");
			return deps.run(args);
		};
		leftovers({ root, sid, message: "see One", ...deps, run });
		expect(leftovers({ root, sid, ...deps })?.left.map((w) => w.hwnd)).toEqual([
			8,
		]);
	});
	it("stops waiting for Chrome to quit on elapsed time, not on its count of polls", () => {
		const { host, deps } = fakeHost({ processes: 0, windows: [] });
		recordBefore({ root, sid, command: LAUNCH, seatProfile: noSeat, ...deps });
		host.processes = 12;
		host.windows = [{ hwnd: 7, title: "a" }];
		recordAfter({ root, sid, command: LAUNCH, ...deps });
		let reads = 0;
		const run = (args: string[]) => {
			reads++;
			deps.sleep(2500);
			const out = JSON.parse(deps.run(args));
			return JSON.stringify({ ...out, processes: 3 });
		};
		closeSessionWindows({ root, sid, ...deps, run, quitWaitMs: 10_000 });
		expect(reads).toBe(6);
	});
});
