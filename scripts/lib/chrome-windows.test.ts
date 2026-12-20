// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	childWindowsSince,
	closeChildLeftovers,
	closeKept,
	closeOpenedSince,
	closeSessionWindows,
	readLeftovers,
	recordAfter,
	recordBefore,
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

const LAUNCH = `"/mnt/c/Program Files/Google/Chrome/Application/chrome.exe" --profile-directory="Profile 2" "https://example.com" &`;

let root = "";
const sid = "00000000-0000-4000-8000-000000008188";

beforeEach(() => {
	root = fs.mkdtempSync(path.join(os.tmpdir(), "chrome-windows-"));
});

afterEach(() => {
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
) {
	const { host, deps } = fakeHost({ processes: 0, windows: [] });
	recordBefore({ root, sid, command, seatProfile, ...deps });
	host.processes = 11;
	host.windows = [{ hwnd: 7, title: "Page - Google Chrome" }];
	recordAfter({ root, sid, command, ...deps });
	return leftovers({ root, sid, ...deps });
}

describe("#8188: which commands launch Chrome, and in which profile", () => {
	it.each([
		[LAUNCH, "Profile 2"],
		[
			`'/mnt/c/.../chrome.exe' --profile-directory=Default about:blank`,
			"Default",
		],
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

	it("names the Chrome child's profile from its seat", () => {
		const found = launchFromCold(
			"node scripts/claude-child.js chrome --config-dir /h/.claude3 --pages 1 --prompt-file p",
			(seat) => (seat === "/h/.claude3" ? "Profile 1" : null),
		);
		expect(found?.left.map((w) => w.profile)).toEqual(["Profile 1"]);
	});

	it.each([
		'powershell.exe -Command "Get-Process chrome"',
		"node scripts/claude-child.js chrome-close --sweep",
		"grep -n chrome.exe scripts/lib/windows-host.js",
		"node scripts/claude-child.js chrome --config-dir /h/.claude3 --pages 1 --prompt-file p --hand-over",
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
		});
		host.windows = [];
		expect(leftovers({ root, sid, ...deps })?.left).toEqual([]);
	});

	it("never counts a window that was open before the launch", () => {
		const founder = { hwnd: 3, title: "Inbox - Google Chrome" };
		const { host, deps } = fakeHost({ processes: 9, windows: [founder] });
		recordBefore({ root, sid, command: LAUNCH, seatProfile: noSeat, ...deps });
		host.windows = [
			founder,
			{ hwnd: 8, title: "Example Domain - Google Chrome" },
		];
		recordAfter({ root, sid, command: LAUNCH, ...deps });
		const found = leftovers({ root, sid, ...deps });
		expect(found?.left.map((w) => w.hwnd)).toEqual([8]);
		expect(found?.chromeLeft).toBe(0);
	});

	it("waits for the window a launch opens a few seconds later", () => {
		const { host, tick, deps } = fakeHost({ processes: 0, windows: [] });
		recordBefore({ root, sid, command: LAUNCH, seatProfile: noSeat, ...deps });
		const late = {
			...deps,
			sleep: (ms: number) => {
				tick(ms);
				host.processes = 11;
				host.windows = [{ hwnd: 9, title: "Late - Google Chrome" }];
			},
		};
		recordAfter({ root, sid, command: LAUNCH, ...late });
		expect(leftovers({ root, sid, ...deps })?.left.map((w) => w.hwnd)).toEqual([
			9,
		]);
	});

	it("claims at stop the window a cold launch made after its own hook gave up", () => {
		const { host, deps } = fakeHost({ processes: 0, windows: [] });
		recordBefore({ root, sid, command: LAUNCH, seatProfile: noSeat, ...deps });
		recordAfter({ root, sid, command: LAUNCH, ...deps });
		host.processes = 11;
		host.windows = [{ hwnd: 9, title: "Slow - Google Chrome" }];
		const found = leftovers({ root, sid, ...deps });
		expect(found?.left.map((w) => w.hwnd)).toEqual([9]);
	});

	it("waits a second, not five, for a launch into a running Chrome", () => {
		const { tick, deps } = fakeHost({ processes: 2, windows: [] });
		recordBefore({ root, sid, command: LAUNCH, seatProfile: noSeat, ...deps });
		let slept = 0;
		recordAfter({
			root,
			sid,
			command: LAUNCH,
			...deps,
			sleep: (ms) => {
				slept += ms;
				tick(ms);
			},
		});
		expect(slept).toBe(1000);
	});

	it("gives the reason where Chrome cannot be read, for the hook to log", () => {
		const run = () => {
			throw new Error("bridge down");
		};
		expect(
			recordBefore({ root, sid, command: LAUNCH, seatProfile: noSeat, run }),
		).toContain("bridge down");
	});

	it("never claims a window that appeared after the launch's claim", () => {
		const { host, deps } = fakeHost({ processes: 2, windows: [] });
		recordBefore({ root, sid, command: LAUNCH, seatProfile: noSeat, ...deps });
		recordAfter({ root, sid, command: LAUNCH, ...deps });
		host.windows = [{ hwnd: 9, title: "Someone's - Google Chrome" }];
		expect(leftovers({ root, sid, ...deps })?.left).toEqual([]);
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
			note: expect.stringContaining("1 window(s) it did not open"),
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
		expect(end).toMatchObject({ processes: 0, note: null });
		expect("closed" in end && end.closed.map((w) => w.hwnd)).toEqual([7, 8]);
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

	it("says so when Chrome it started outlives its windows", () => {
		const { host, deps } = fakeHost({ processes: 0, windows: [] });
		host.processes = 5;
		const end = closeChildLeftovers({ processes: 0, windows: [] }, null, deps);
		expect(end.notes).toEqual([
			"Chrome, which this run started, still runs 5 process(es) with no window.",
		]);
	});
});

describe("#8302: a child launched into a running Chrome closes the blank window it left in its seat's profile", () => {
	const blank = {
		hwnd: 4,
		title: "New tab - Google Chrome",
		app: "Chrome.UserData.Profile1",
	};
	const before = { processes: 2, windows: [] };

	it("closes a blank window new in the seat's profile and leaves Chrome running", () => {
		const { host, deps } = fakeHost({ processes: 2, windows: [] });
		const founder = { hwnd: 5, title: "Inbox", app: "Chrome" };
		host.windows = [blank, founder];
		expect(closeChildLeftovers(before, "Profile 1", deps)).toEqual({
			closed: [4],
			notes: [],
		});
		expect(host.windows).toEqual([founder]);
	});

	it.each<[string, Win & { app?: string }, string | null]>([
		["in another profile", { ...blank, app: "Chrome" }, "Profile 1"],
		["showing a page", { ...blank, title: "Inbox" }, "Profile 1"],
		["titled like a blank", { ...blank, title: "New tab ideas" }, "Profile 1"],
		["of no readable profile", { hwnd: 4, title: "New tab" }, "Profile 1"],
		["where the seat's profile is unknown", blank, null],
	])("leaves a new window %s", (_, window, profile) => {
		const { host, deps } = fakeHost({ processes: 2, windows: [] });
		host.windows = [window];
		expect(closeChildLeftovers(before, profile, deps).closed).toEqual([]);
		expect(host.windows).toEqual([window]);
	});

	it("leaves another profile's window, and Chrome, up where the child's launch started Chrome", () => {
		const { host, deps } = fakeHost({ processes: 0, windows: [] });
		const founder = { hwnd: 5, title: "Inbox", app: "Chrome" };
		host.processes = 12;
		host.windows = [blank, founder];
		const cold = { processes: 0, windows: [] };
		expect(closeChildLeftovers(cold, "Profile 1", deps)).toEqual({
			closed: [4],
			notes: [expect.stringContaining("1 window(s) it did not open")],
		});
		expect(host.windows).toEqual([founder]);
	});

	it("says so where the windows before the child could not be read", () => {
		const { deps } = fakeHost({ processes: 2, windows: [blank] });
		expect(closeChildLeftovers({ why: "boom" }, "Profile 1", deps)).toEqual({
			closed: [],
			notes: ["boom, so no window was closed."],
		});
	});

	it("leaves a blank window that was open before the child", () => {
		const { deps } = fakeHost({ processes: 2, windows: [blank] });
		const was = { processes: 2, windows: [blank] };
		expect(closeChildLeftovers(was, "Profile 1", deps).closed).toEqual([]);
	});

	it("matches the Default profile's windows", () => {
		const window = { ...blank, app: "Chrome" };
		const after = { processes: 2, windows: [window] };
		expect(childWindowsSince(before, after, "Default")).toEqual([window]);
	});

	it("closes a kept window once it is blank, never while it shows a page", () => {
		const { host, deps } = fakeHost({ processes: 2, windows: [] });
		host.windows = [{ ...blank, title: "Billing" }];
		expect(closeKept([4], false, deps).closed).toEqual([]);
		host.windows = [blank];
		expect(closeKept([4], false, deps).closed).toEqual([4]);
	});
});

describe("#8190: a read from outside the desktop's session takes seconds and may fail", () => {
	it("counts the launch wait in elapsed time, as a read from outside the desktop's session takes seconds", () => {
		const { deps } = fakeHost({ processes: 0, windows: [] });
		recordBefore({ root, sid, command: LAUNCH, seatProfile: noSeat, ...deps });
		let reads = 0;
		const slow = (args: string[]) => {
			reads++;
			deps.sleep(2500);
			return deps.run(args);
		};
		recordAfter({ root, sid, command: LAUNCH, ...deps, run: slow });
		expect(reads).toBe(2);
	});
	it("leaves a cold launch's claim to the stop where its read fails", () => {
		const { host, deps } = fakeHost({ processes: 0, windows: [] });
		recordBefore({ root, sid, command: LAUNCH, seatProfile: noSeat, ...deps });
		const run = () => {
			throw new Error("relay gave up");
		};
		expect(recordAfter({ root, sid, command: LAUNCH, ...deps, run })).toContain(
			"claimed at stop",
		);
		host.processes = 11;
		host.windows = [{ hwnd: 9, title: "Slow - Google Chrome" }];
		expect(leftovers({ root, sid, ...deps })?.left.map((w) => w.hwnd)).toEqual([
			9,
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
		expect(reads).toBe(5);
	});
});
