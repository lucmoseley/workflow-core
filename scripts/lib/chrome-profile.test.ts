// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { wakeChromeProfile } from "./chrome-profile.mts";
import { wakeChrome } from "./chrome-windows.mts";
import { buildFakeDesktop } from "./chrome-windows-fake.ts";
import { writeFakeBin } from "./fake-bin.ts";
import { toWin } from "./windows-host.js";

let dir = "";
let users = "";
let seat = "";
let exe = "";

let launches: string[] = [];
let pairWaitsDone = 0;

const BLANK_1 = {
	hwnd: 1,
	title: "New tab - Google Chrome",
	app: "Chrome.UserData.Profile1",
};
const RUNNING = { processes: 9, windows: [BLANK_1] };
const ELSEWHERE_7 = {
	hwnd: 7,
	title: "Test page - Google Chrome",
	app: "Chrome.probe.Default",
};
const OTHER_3 = {
	hwnd: 3,
	title: "Inbox - Google Chrome",
	app: "Chrome.UserData.Profile2",
};

const countedPairWait = async () => {
	pairWaitsDone += 1;
};

const writeLocalState = (user: string, cache: Record<string, object>) => {
	const store = path.join(users, user, "AppData/Local/Google/Chrome/User Data");
	fs.mkdirSync(store, { recursive: true });
	fs.writeFileSync(
		path.join(store, "Local State"),
		JSON.stringify({ profile: { info_cache: cache } }),
	);
};

const writeSeatAccount = (email: string) =>
	fs.writeFileSync(
		path.join(seat, ".claude.json"),
		JSON.stringify({ oauthAccount: { emailAddress: email } }),
	);

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "chrome-profile-"));
	users = path.join(dir, "Users");
	seat = path.join(dir, ".claude2");
	fs.mkdirSync(seat);
	exe = writeFakeBin(dir, "chrome", "");
	launches = [];
	pairWaitsDone = 0;
});

afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});

const stubDesktop = (desktop: ReturnType<typeof buildFakeDesktop>) => {
	const env = desktop.buildEnv({
		"Profile 1": { user_name: "seat@example.com" },
	});
	for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
};

const buildDeps = () => ({
	usersDir: users,
	chromeExe: exe,
	launch: ({ profile }: { profile: string }) => {
		launches.push(profile);
		return "windowless" as const;
	},
	readState: () => RUNNING,
	pairWait: countedPairWait,
});

describe("wakeChromeProfile", () => {
	it("loads the one profile signed in to the seat's account, any case, then waits for the pairing", async () => {
		writeSeatAccount("seat@example.com");
		writeLocalState("me", {
			Default: { user_name: "other@example.com" },
			"Profile 1": { user_name: "Seat@Example.com" },
		});
		expect(await wakeChromeProfile(seat, buildDeps())).toBeNull();
		expect(pairWaitsDone).toBe(1);
		expect(launches).toEqual(["Profile 1"]);
	});

	it("says why, and waits for no pairing, where Chrome does not start", async () => {
		writeSeatAccount("seat@example.com");
		writeLocalState("me", { "Profile 1": { user_name: "seat@example.com" } });
		const why = await wakeChromeProfile(seat, {
			...buildDeps(),
			launch: () => ({
				why: "Chrome exited 1 and opened no window",
				mayOpenLate: false,
			}),
		});
		expect(why).toBe("Chrome exited 1 and opened no window");
		expect(pairWaitsDone).toBe(0);
	});

	it("says why where Chrome is not running once the pairing had its time (#8580)", async () => {
		writeSeatAccount("seat@example.com");
		writeLocalState("me", { "Profile 1": { user_name: "seat@example.com" } });
		const why = await wakeChromeProfile(seat, {
			...buildDeps(),
			readState: () => ({
				processes: 9,
				windows: pairWaitsDone > 0 ? [ELSEWHERE_7] : [BLANK_1],
			}),
		});
		expect(why).toBe("Chrome quit again after it was started");
	});

	it.each([
		{ does: "expects a late window", mayOpenLate: true, lateCalls: 1 },
		{ does: "expects none", mayOpenLate: false, lateCalls: 0 },
	])(
		"$does where the launch says so (#8580)",
		async ({ mayOpenLate, lateCalls }) => {
			writeSeatAccount("seat@example.com");
			writeLocalState("me", { "Profile 1": { user_name: "seat@example.com" } });
			const onLate = vi.fn();
			await wakeChromeProfile(seat, {
				...buildDeps(),
				launch: () => ({ why: "no window opened", mayOpenLate }),
				onLate,
			});
			expect(onLate).toHaveBeenCalledTimes(lateCalls);
		},
	);

	it.each([
		{ fails: "exits in error", exit: 21, mayOpenLate: false },
		{ fails: "shows nothing in time", exit: 0, mayOpenLate: true },
	])(
		"tells a Chrome that $fails from one whose window may yet open (#8580)",
		({ exit, mayOpenLate }) => {
			const desktop = buildFakeDesktop(dir);
			desktop.write([]);
			stubDesktop(desktop);
			desktop.writePowershell({ refusedWith: exit });
			expect(wakeChrome({ exe, profile: "Profile 1" })).toMatchObject({
				mayOpenLate,
			});
		},
	);

	it("gives the reason where the path of Chrome cannot be told to Windows (#8580)", () => {
		stubDesktop(buildFakeDesktop(dir));
		vi.stubEnv("WFC_WSLPATH", writeFakeBin(dir, "wslpath-failing", "exit 1"));
		expect(wakeChrome({ exe, profile: "Profile 1" })).toMatchObject({
			why: expect.stringContaining("Chrome's window was not seen"),
		});
	});

	it("hands over the window it opened before it waits for the pairing (#8580)", async () => {
		writeSeatAccount("seat@example.com");
		writeLocalState("me", { "Profile 1": { user_name: "seat@example.com" } });
		const opened: unknown[] = [];
		const why = await wakeChromeProfile(seat, {
			...buildDeps(),
			launch: () => ({ window: BLANK_1, startedChrome: true }),
			onOpened: (shown) => {
				opened.push({ ...shown, pairWaitsDone });
			},
		});
		expect(why).toBeNull();
		expect(opened).toEqual([
			{ window: BLANK_1, startedChrome: true, pairWaitsDone: 0 },
		]);
	});

	it.each([
		{ shown: [], state: "shows no window", opened: [BLANK_1] },
		{ shown: [OTHER_3], state: "shows a window", opened: [] },
		{
			shown: [ELSEWHERE_7],
			state: "shows only another user data folder's window",
			opened: [{ ...BLANK_1, hwnd: 8 }],
		},
	])(
		"opens a window through the Windows script only where Chrome shows none: it $state (#8580)",
		async ({ shown, opened }) => {
			writeSeatAccount("seat@example.com");
			const desktop = buildFakeDesktop(dir);
			desktop.write(shown);
			stubDesktop(desktop);
			const why = await wakeChromeProfile(seat, {
				usersDir: path.join(dir, "users"),
				chromeExe: exe,
				pairWait: countedPairWait,
			});
			expect(why).toBeNull();
			expect(desktop.read()).toEqual([...shown, ...opened]);
			const args =
				desktop.readCalls().find((call) => call.includes("wake")) ?? [];
			expect(args[args.indexOf("-File") + 1]).toMatch(/chrome-windows\.ps1$/);
			expect(args.slice(args.indexOf("wake"))).toEqual([
				"wake",
				"-Exe",
				toWin(exe),
				"-ProfileDirectory",
				"Profile 1",
				"-App",
				"Chrome.UserData.Profile1",
				"-WaitMs",
				"60000",
			]);
		},
	);

	it("loads a seat's profile once a process", async () => {
		writeSeatAccount("seat@example.com");
		writeLocalState("me", { "Profile 1": { user_name: "seat@example.com" } });
		await Promise.all([
			wakeChromeProfile(seat, buildDeps()),
			wakeChromeProfile(seat, buildDeps()),
		]);
		expect(launches).toHaveLength(1);
	});

	it("loads nothing where two profiles are signed in to the account", async () => {
		writeSeatAccount("seat@example.com");
		writeLocalState("me", {
			Default: { user_name: "seat@example.com" },
			"Profile 2": { user_name: "seat@example.com" },
		});
		expect(await wakeChromeProfile(seat, buildDeps())).toBe(
			"2 Chrome profiles are signed in to seat@example.com",
		);
		expect(launches).toEqual([]);
	});

	it("loads nothing where Windows has two Chrome users", async () => {
		writeSeatAccount("seat@example.com");
		writeLocalState("a", {});
		writeLocalState("b", {});
		expect(await wakeChromeProfile(seat, buildDeps())).toBe(
			`2 Chrome Local State files under ${users}, not one`,
		);
		expect(launches).toEqual([]);
	});

	it("says why where Windows has no Chrome user", async () => {
		writeSeatAccount("seat@example.com");
		fs.mkdirSync(users);
		expect(await wakeChromeProfile(seat, buildDeps())).toBe(
			`0 Chrome Local State files under ${users}, not one`,
		);
		expect(launches).toEqual([]);
	});

	it("says why where the Windows users folder is unreadable", async () => {
		writeSeatAccount("seat@example.com");
		expect(await wakeChromeProfile(seat, buildDeps())).toMatch(
			`${users} is unreadable (ENOENT`,
		);
		expect(launches).toEqual([]);
	});

	it("says why where Chrome's Local State is not JSON", async () => {
		writeSeatAccount("seat@example.com");
		writeLocalState("me", {});
		fs.writeFileSync(
			path.join(users, "me/AppData/Local/Google/Chrome/User Data/Local State"),
			"{",
		);
		expect(await wakeChromeProfile(seat, buildDeps())).toMatch(
			/^Chrome's Local State is unreadable \(/,
		);
		expect(launches).toEqual([]);
	});

	it("does nothing on a machine with no Windows Chrome", async () => {
		fs.rmSync(exe);
		expect(await wakeChromeProfile(seat, buildDeps())).toBeNull();
		expect(launches).toEqual([]);
	});

	it("says why where the seat names no account", async () => {
		expect(await wakeChromeProfile(seat, buildDeps())).toBe(
			`${seat} names no claude.ai account`,
		);
		expect(launches).toEqual([]);
	});
});
