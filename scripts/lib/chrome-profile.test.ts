// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { findChromeProfile, wakeChromeProfile } from "./chrome-profile.js";

let dir = "";
let users = "";
let seat = "";
let exe = "";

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
	exe = path.join(dir, "browser");
	fs.mkdirSync(seat);
	fs.writeFileSync(exe, "");
});

afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});

const buildDeps = (status: number | null = 0) => {
	const launches: string[][] = [];
	const sleeps: number[] = [];
	return {
		launches,
		sleeps,
		deps: {
			usersDir: users,
			chromeExe: exe,
			launch: (_exe: string, args: string[]) => {
				launches.push(args);
				return { status, stderr: status === 0 ? "" : "boom\nmore" };
			},
			sleep: (ms: number) => {
				sleeps.push(ms);
			},
		},
	};
};

describe("findChromeProfile", () => {
	it("names the one profile signed in to the account, any case", () => {
		writeLocalState("me", {
			Default: { user_name: "other@example.com" },
			"Profile 2": { user_name: "Seat@Example.com" },
		});
		expect(findChromeProfile("seat@example.com", users)).toEqual({
			profile: "Profile 2",
		});
	});

	it("names no profile where two are signed in to the account", () => {
		writeLocalState("me", {
			Default: { user_name: "seat@example.com" },
			"Profile 2": { user_name: "seat@example.com" },
		});
		expect(findChromeProfile("seat@example.com", users)).toEqual({
			why: "2 Chrome profiles are signed in to seat@example.com",
		});
	});

	it("names no profile where Windows has two Chrome users", () => {
		writeLocalState("a", {});
		writeLocalState("b", {});
		expect(findChromeProfile("seat@example.com", users)).toEqual({
			why: `2 Chrome Local State files under ${users}, not one`,
		});
	});
});

describe("wakeChromeProfile", () => {
	it("loads the seat's profile with no window, then waits for the pairing", () => {
		writeSeatAccount("seat@example.com");
		writeLocalState("me", { "Profile 1": { user_name: "seat@example.com" } });
		const { deps, launches, sleeps } = buildDeps();
		expect(wakeChromeProfile(seat, deps)).toBeNull();
		expect(launches).toEqual([
			["--profile-directory=Profile 1", "--no-startup-window"],
		]);
		expect(sleeps).toHaveLength(1);
	});

	it("does nothing on a machine with no Windows Chrome", () => {
		const { deps, launches } = buildDeps();
		fs.rmSync(exe);
		expect(wakeChromeProfile(seat, deps)).toBeNull();
		expect(launches).toEqual([]);
	});

	it("says why where the seat names no account", () => {
		const { deps, launches } = buildDeps();
		expect(wakeChromeProfile(seat, deps)).toBe(
			`${seat} names no claude.ai account`,
		);
		expect(launches).toEqual([]);
	});

	it("says why where chrome.exe fails", () => {
		writeSeatAccount("seat@example.com");
		writeLocalState("me", { "Profile 1": { user_name: "seat@example.com" } });
		const { deps, sleeps } = buildDeps(1);
		expect(wakeChromeProfile(seat, deps)).toBe(
			"chrome.exe exited 1 loading Profile 1: boom\nmore",
		);
		expect(sleeps).toEqual([]);
	});
});
