// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { wakeChromeProfile } from "./chrome-profile.mts";
import { relayedArgv } from "./desktop-powershell-fake.ts";
import { writeFakeBin } from "./fake-bin.ts";

let dir = "";
let users = "";
let seat = "";
let exe = "";

let launches: string[] = [];
let pairWaitsDone = 0;

const RUNNING = { processes: 9, windows: [] };
const BLANK = { hwnd: 4, title: "New tab - Google Chrome" };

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

const buildDeps = () => ({
	usersDir: users,
	chromeExe: exe,
	launch: (_exe: string, profile: string) => {
		launches.push(profile);
		return { window: null, startedChrome: false };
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
			launch: () => ({ why: "Chrome exited 1 and opened no window" }),
		});
		expect(why).toBe("Chrome exited 1 and opened no window");
		expect(pairWaitsDone).toBe(0);
	});

	it("says why where Chrome is not running once the pairing had its time (#8580)", async () => {
		writeSeatAccount("seat@example.com");
		writeLocalState("me", { "Profile 1": { user_name: "seat@example.com" } });
		const why = await wakeChromeProfile(seat, {
			...buildDeps(),
			readState: () => ({ processes: pairWaitsDone > 0 ? 0 : 9, windows: [] }),
		});
		expect(why).toBe("Chrome quit again after it was started");
	});

	it("hands over the window it opened before it waits for the pairing (#8580)", async () => {
		writeSeatAccount("seat@example.com");
		writeLocalState("me", { "Profile 1": { user_name: "seat@example.com" } });
		const opened: unknown[] = [];
		const why = await wakeChromeProfile(seat, {
			...buildDeps(),
			launch: () => ({ window: BLANK, startedChrome: true }),
			onOpened: (window, startedChrome) => {
				opened.push({ window, startedChrome, pairWaitsDone });
			},
		});
		expect(why).toBeNull();
		expect(opened).toEqual([
			{ window: BLANK, startedChrome: true, pairWaitsDone: 0 },
		]);
	});

	it("launches through the Windows script, which reaches the desktop's session", async () => {
		writeSeatAccount("seat@example.com");
		writeLocalState("me", { "Profile 1": { user_name: "seat@example.com" } });
		const log = path.join(dir, "powershell-args.log");
		vi.stubEnv(
			"WFC_POWERSHELL",
			writeFakeBin(
				dir,
				"powershell",
				`printf '%s\\n' "$@" > ${log}
echo '{"windowless":true}'`,
			),
		);
		vi.stubEnv("WFC_WSLPATH", writeFakeBin(dir, "wslpath", 'echo "win:$2"'));
		const { usersDir, chromeExe, pairWait, readState } = buildDeps();
		expect(
			await wakeChromeProfile(seat, {
				usersDir,
				chromeExe,
				pairWait,
				readState,
			}),
		).toBeNull();
		const args = relayedArgv(fs.readFileSync(log, "utf8").split("\n")) ?? [];
		expect(args[args.indexOf("-File") + 1]).toMatch(/chrome-windows\.ps1$/);
		expect(args.slice(args.indexOf("wake")).slice(0, 7)).toEqual([
			"wake",
			"-Exe",
			`win:${exe}`,
			"-ProfileDirectory",
			"Profile 1",
			"-App",
			"Chrome.UserData.Profile1",
		]);
	});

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
