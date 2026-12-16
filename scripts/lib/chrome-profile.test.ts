// @vitest-environment node
import type { ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readChromeLaunches, writeFakeChrome } from "./chrome-fake.ts";
import { wakeChromeProfile } from "./chrome-profile.mts";
import { exitCodeOf } from "./process-fixture.ts";

let dir = "";
let users = "";
let seat = "";
let exe = "";

let pairWaitsDone = 0;

const countedPairWait = async (child: ChildProcess) => {
	await exitCodeOf(child);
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
	vi.stubEnv("WFC_USER_MANAGER", "no");
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "chrome-profile-"));
	users = path.join(dir, "Users");
	seat = path.join(dir, ".claude2");
	fs.mkdirSync(seat);
	exe = writeFakeChrome(dir, 0);
	pairWaitsDone = 0;
});

afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});

const buildDeps = () => ({
	usersDir: users,
	chromeExe: exe,
	pairWait: countedPairWait,
});

describe("wakeChromeProfile", () => {
	it("loads the one profile signed in to the seat's account, any case, with no window, then waits for the pairing", async () => {
		writeSeatAccount("seat@example.com");
		writeLocalState("me", {
			Default: { user_name: "other@example.com" },
			"Profile 1": { user_name: "Seat@Example.com" },
		});
		expect(await wakeChromeProfile(seat, buildDeps())).toBeNull();
		expect(pairWaitsDone).toBe(1);
		expect(readChromeLaunches(dir)).toEqual([
			"--profile-directory=Profile 1 --no-startup-window",
		]);
	});

	it("says why where Chrome's launcher fails within the pairing wait", async () => {
		writeSeatAccount("seat@example.com");
		writeLocalState("me", { "Profile 1": { user_name: "seat@example.com" } });
		writeFakeChrome(dir, 3);
		expect(await wakeChromeProfile(seat, buildDeps())).toBe(
			"Chrome's launcher exited 3",
		);
	});

	it("ends the pairing wait once the launcher fails", async () => {
		writeSeatAccount("seat@example.com");
		writeLocalState("me", { "Profile 1": { user_name: "seat@example.com" } });
		writeFakeChrome(dir, 3);
		let waitSignal: AbortSignal | undefined;
		const why = await wakeChromeProfile(seat, {
			...buildDeps(),
			pairWait: (_child, signal) => {
				waitSignal = signal;
				return new Promise((resolve) =>
					signal.addEventListener("abort", resolve),
				);
			},
		});
		expect(why).toBe("Chrome's launcher exited 3");
		expect(waitSignal?.aborted).toBe(true);
	});

	it("says why where the pairing wait fails", async () => {
		writeSeatAccount("seat@example.com");
		writeLocalState("me", { "Profile 1": { user_name: "seat@example.com" } });
		expect(
			await wakeChromeProfile(seat, {
				...buildDeps(),
				pairWait: async (child) => {
					await exitCodeOf(child);
					throw new Error("boom");
				},
			}),
		).toBe("the pairing wait failed (boom)");
	});

	it("loads a seat's profile once a process", async () => {
		writeSeatAccount("seat@example.com");
		writeLocalState("me", { "Profile 1": { user_name: "seat@example.com" } });
		await Promise.all([
			wakeChromeProfile(seat, buildDeps()),
			wakeChromeProfile(seat, buildDeps()),
		]);
		expect(readChromeLaunches(dir)).toHaveLength(1);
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
		expect(readChromeLaunches(dir)).toEqual([]);
	});

	it("loads nothing where Windows has two Chrome users", async () => {
		writeSeatAccount("seat@example.com");
		writeLocalState("a", {});
		writeLocalState("b", {});
		expect(await wakeChromeProfile(seat, buildDeps())).toBe(
			`2 Chrome Local State files under ${users}, not one`,
		);
		expect(readChromeLaunches(dir)).toEqual([]);
	});

	it("says why where Windows has no Chrome user", async () => {
		writeSeatAccount("seat@example.com");
		fs.mkdirSync(users);
		expect(await wakeChromeProfile(seat, buildDeps())).toBe(
			`0 Chrome Local State files under ${users}, not one`,
		);
		expect(readChromeLaunches(dir)).toEqual([]);
	});

	it("says why where the Windows users folder is unreadable", async () => {
		writeSeatAccount("seat@example.com");
		expect(await wakeChromeProfile(seat, buildDeps())).toMatch(
			`${users} is unreadable (ENOENT`,
		);
		expect(readChromeLaunches(dir)).toEqual([]);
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
		expect(readChromeLaunches(dir)).toEqual([]);
	});

	it("does nothing on a machine with no Windows Chrome", async () => {
		fs.rmSync(exe);
		expect(await wakeChromeProfile(seat, buildDeps())).toBeNull();
		expect(readChromeLaunches(dir)).toEqual([]);
	});

	it("says why where the seat names no account", async () => {
		expect(await wakeChromeProfile(seat, buildDeps())).toBe(
			`${seat} names no claude.ai account`,
		);
		expect(readChromeLaunches(dir)).toEqual([]);
	});
});
