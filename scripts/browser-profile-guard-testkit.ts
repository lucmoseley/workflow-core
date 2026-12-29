import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect } from "vitest";

// guess, #8681
export const HOOK_TIMEOUT_MS = 10_000;
export const CONFIG_DIR_LIB = path.join(__dirname, "lib/config-dir.sh");
export const HOOK = path.resolve(__dirname, "browser-profile-guard.sh");
export const OPENER = "node scripts/open-in-chrome.mts --profile";

export const CHROME =
	'"/mnt/c/Program Files/Google/Chrome/Application/chrome.exe"';
export const OPENER_OFF =
	"BROWSER='C:\\Windows\\System32\\where.exe' WSLENV=BROWSER/w";

export const ACCOUNT = "travel@example.test";
export const INFO_CACHE = {
	Default: { name: "Person 1", user_name: "other@example.test" },
	"Profile 1": { name: "Travel", user_name: ACCOUNT },
	"Profile 2": { name: "Work", user_name: "work@example.test" },
};
export const LOCAL_STATE = "AppData/Local/Google/Chrome/User Data/Local State";

let dir: string;
let fixtures = 0;

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "browser-profile-guard-"));
});

afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});

export const tree = (files: Record<string, unknown>): string => {
	const root = path.join(dir, `f${fixtures++}`);
	fs.mkdirSync(root, { recursive: true });
	for (const [rel, body] of Object.entries(files)) {
		const file = path.join(root, rel);
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.writeFileSync(
			file,
			typeof body === "string" ? body : JSON.stringify(body),
		);
	}
	return root;
};

export const buildStore = (infoCache: unknown) => ({
	profile: { info_cache: infoCache },
});
export const buildAccount = (email: string) => ({
	oauthAccount: { emailAddress: email, displayName: "x" },
});

export interface World {
	claudeJson?: unknown;
	stores?: unknown[];
}

export const run = (
	command: string,
	{
		claudeJson = buildAccount(ACCOUNT),
		stores = [buildStore(INFO_CACHE)],
	}: World,
	bashArgs: string[] = [],
) => {
	const configDir = tree(
		claudeJson === null ? {} : { ".claude.json": claudeJson },
	);
	const users = tree(
		Object.fromEntries(stores.map((s, i) => [`u${i}/${LOCAL_STATE}`, s])),
	);
	return spawnSync("bash", [...bashArgs, HOOK], {
		input: JSON.stringify({ tool_input: { command } }),
		env: {
			...process.env,
			CLAUDE_CONFIG_DIR: configDir,
			BROWSER_GUARD_WINDOWS_USERS: users,
		},
		encoding: "utf8",
		timeout: HOOK_TIMEOUT_MS,
	});
};

export const readReasonFor = (command: string, world: World = {}): string => {
	const r = run(command, world);
	expect(r.status).toBe(0);
	expect(r.stderr).toBe("");
	if (!r.stdout.trim()) return "";
	return JSON.parse(r.stdout).hookSpecificOutput.permissionDecisionReason;
};

export const verdict = (command: string) => {
	const reason = readReasonFor(command);
	if (!reason) return "allow";
	if (reason.startsWith("A page chrome.exe opens directly is on no record"))
		return "chrome";
	if (reason.startsWith("This opens the URL in the Windows default browser"))
		return "default-browser";
	if (reason.startsWith("This tool opens the Windows default browser itself"))
		return "login-tool";
	return reason;
};
