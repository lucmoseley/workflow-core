// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { wakeChromeProfile } from "./chrome-profile.js";

let dir = "";
let users = "";
let seat = "";
let exe = "";
let argLog = "";

// guess, #6128
const PAIR_WAIT_MS = 500;

const writeBrowser = (exit: number) => {
	fs.writeFileSync(exe, `#!/bin/sh\necho "$@" >> '${argLog}'\nexit ${exit}\n`);
	fs.chmodSync(exe, 0o755);
};

const launches = () =>
	fs.existsSync(argLog)
		? fs.readFileSync(argLog, "utf8").trim().split("\n")
		: [];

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
	exe = path.join(dir, "browser");
	argLog = path.join(dir, "args.log");
	fs.mkdirSync(seat);
	writeBrowser(0);
});

afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});

const buildDeps = () => ({
	usersDir: users,
	chromeExe: exe,
	pairWaitMs: PAIR_WAIT_MS,
});

describe("wakeChromeProfile", () => {
	it("loads the one profile signed in to the seat's account, any case, with no window, then waits for the pairing", async () => {
		writeSeatAccount("seat@example.com");
		writeLocalState("me", {
			Default: { user_name: "other@example.com" },
			"Profile 1": { user_name: "Seat@Example.com" },
		});
		const started = Date.now();
		expect(await wakeChromeProfile(seat, buildDeps())).toBeNull();
		expect(Date.now() - started).toBeGreaterThanOrEqual(PAIR_WAIT_MS - 10);
		expect(launches()).toEqual([
			"--profile-directory=Profile 1 --no-startup-window",
		]);
	});

	it("says why where Chrome's launcher fails within the pairing wait", async () => {
		writeSeatAccount("seat@example.com");
		writeLocalState("me", { "Profile 1": { user_name: "seat@example.com" } });
		writeBrowser(3);
		expect(await wakeChromeProfile(seat, buildDeps())).toBe(
			"Chrome's launcher exited 3",
		);
	});

	it("loads a seat's profile once a process", async () => {
		writeSeatAccount("seat@example.com");
		writeLocalState("me", { "Profile 1": { user_name: "seat@example.com" } });
		await Promise.all([
			wakeChromeProfile(seat, buildDeps()),
			wakeChromeProfile(seat, buildDeps()),
		]);
		expect(launches()).toHaveLength(1);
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
		expect(launches()).toEqual([]);
	});

	it("loads nothing where Windows has two Chrome users", async () => {
		writeSeatAccount("seat@example.com");
		writeLocalState("a", {});
		writeLocalState("b", {});
		expect(await wakeChromeProfile(seat, buildDeps())).toBe(
			`2 Chrome Local State files under ${users}, not one`,
		);
		expect(launches()).toEqual([]);
	});

	it("says why where Windows has no Chrome user", async () => {
		writeSeatAccount("seat@example.com");
		fs.mkdirSync(users);
		expect(await wakeChromeProfile(seat, buildDeps())).toBe(
			`0 Chrome Local State files under ${users}, not one`,
		);
		expect(launches()).toEqual([]);
	});

	it("says why where the Windows users folder is unreadable", async () => {
		writeSeatAccount("seat@example.com");
		expect(await wakeChromeProfile(seat, buildDeps())).toMatch(
			`${users} is unreadable (ENOENT`,
		);
		expect(launches()).toEqual([]);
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
		expect(launches()).toEqual([]);
	});

	it("does nothing on a machine with no Windows Chrome", async () => {
		fs.rmSync(exe);
		expect(await wakeChromeProfile(seat, buildDeps())).toBeNull();
		expect(launches()).toEqual([]);
	});

	it("says why where the seat names no account", async () => {
		expect(await wakeChromeProfile(seat, buildDeps())).toBe(
			`${seat} names no claude.ai account`,
		);
		expect(launches()).toEqual([]);
	});
});
