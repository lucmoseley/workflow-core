// @vitest-environment node
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readChromeLaunches, writeFakeChrome } from "./chrome-fake.ts";
import { wakeChromeProfile } from "./chrome-profile.mts";
import { exitCodeOf } from "./process-fixture.ts";

const GUARD = path.resolve(__dirname, "../browser-profile-guard.sh");

let dir = "";

beforeEach(() => {
	vi.stubEnv("WFC_USER_MANAGER", "no");
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "chrome-profile-contract-"));
});

afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});

const writeWorld = (email: string, cache: Record<string, unknown>) => {
	const users = path.join(dir, "Users");
	const store = path.join(users, "u/AppData/Local/Google/Chrome/User Data");
	fs.mkdirSync(store, { recursive: true });
	fs.writeFileSync(
		path.join(store, "Local State"),
		JSON.stringify({ profile: { info_cache: cache } }),
	);
	const seat = path.join(dir, "seat");
	fs.mkdirSync(seat);
	fs.writeFileSync(
		path.join(seat, ".claude.json"),
		JSON.stringify({ oauthAccount: { emailAddress: email } }),
	);
	return { users, seat };
};

const libProfile = async (
	users: string,
	seat: string,
): Promise<string | null> => {
	const why = await wakeChromeProfile(seat, {
		usersDir: users,
		chromeExe: writeFakeChrome(dir, 3),
		pairWait: exitCodeOf,
	});
	const [launch, ...more] = readChromeLaunches(dir);
	if (launch === undefined) {
		expect(why).toMatch(/Chrome profiles are signed in to/);
		return null;
	}
	expect(why).toBe("Chrome's launcher exited 3");
	expect(more).toEqual([]);
	return (
		launch.match(/^--profile-directory=(.+) --no-startup-window$/)?.[1] ?? null
	);
};

const guardProfile = (users: string, seat: string): string | null => {
	const r = spawnSync("bash", [GUARD], {
		input: JSON.stringify({ tool_input: { command: "xdg-open https://x" } }),
		env: {
			...process.env,
			CLAUDE_CONFIG_DIR: seat,
			BROWSER_GUARD_WINDOWS_USERS: users,
		},
		encoding: "utf8",
	});
	const reason: string = JSON.parse(r.stdout).hookSpecificOutput
		.permissionDecisionReason;
	return reason.match(/--profile-directory="([^"]+)"/)?.[1] ?? null;
};

describe("the guard and chrome-profile.mts match a seat to the same profile (#6129)", () => {
	it.each<[string, string, Record<string, unknown>, string | null]>([
		[
			"derives the profile whose account matches exactly",
			"travel@example.test",
			{
				Default: { user_name: "x@example.test" },
				P1: { user_name: "travel@example.test" },
			},
			"P1",
		],
		[
			"derives the profile whose account differs only in ASCII case",
			"Travel@Example.test",
			{
				Default: { user_name: "x@example.test" },
				P1: { user_name: "travel@example.TEST" },
			},
			"P1",
		],
		[
			"derives none where two profiles differ only in case",
			"travel@example.test",
			{
				P1: { user_name: "travel@example.test" },
				P2: { user_name: "TRAVEL@example.test" },
			},
			null,
		],
		[
			"derives the match past a non-string user_name",
			"travel@example.test",
			{
				Default: { user_name: 7 },
				P0: "x",
				P1: { user_name: "travel@example.test" },
			},
			"P1",
		],
		[
			"derives none where no profile matches",
			"nobody@example.test",
			{ P1: { user_name: "travel@example.test" } },
			null,
		],
		[
			"derives none where the account differs only in a non-ASCII letter's case",
			"travel@exÄmple.test",
			{ P1: { user_name: "travel@exämple.test" } },
			null,
		],
	])("%s", async (_, email, cache, want) => {
		const { users, seat } = writeWorld(email, cache);
		expect(guardProfile(users, seat)).toBe(want);
		expect(await libProfile(users, seat)).toBe(want);
	});
});
