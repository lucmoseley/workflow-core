// @vitest-environment node

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	ACCOUNT,
	buildAccount,
	buildStore,
	HOOK,
	HOOK_TIMEOUT_MS,
	INFO_CACHE,
	LOCAL_STATE,
	readReasonFor,
	run,
	tree,
	verdict,
	type World,
} from "./browser-profile-guard-testkit.ts";

describe("an underivable profile still refuses, naming none (#5339)", () => {
	it.each<[string, World]>([
		["no .claude.json", { claudeJson: null }],
		["no email in .claude.json", { claudeJson: { oauthAccount: {} } }],
		["an unreadable .claude.json", { claudeJson: "{not json" }],
		["no Local State", { stores: [] }],
		[
			"two Local State files",
			{ stores: [buildStore(INFO_CACHE), buildStore(INFO_CACHE)] },
		],
		[
			"no profile signed in to the account",
			{ claudeJson: buildAccount("nobody@example.test") },
		],
		[
			"two profiles signed in to the account",
			{
				stores: [
					buildStore({ ...INFO_CACHE, "Profile 3": { user_name: ACCOUNT } }),
				],
			},
		],
		["a Local State with no profile store", { stores: [{ browser: {} }] }],
	])("%s", (_, world) => {
		for (const command of [
			"chrome.exe https://x",
			"xdg-open https://x",
			"npm login",
		]) {
			const reason = readReasonFor(command, world);
			expect(reason).not.toBe("");
			expect(reason).not.toMatch(/--profile 'Profile/);
			expect(reason).not.toMatch(/@/);
			expect(reason).toContain("No single Chrome profile could be matched");
		}
	});
});

describe("the default seat's account (#7387)", () => {
	it("is read from ~/.claude.json, never a stale ~/.claude/.claude.json", () => {
		const home = tree({
			".claude.json": buildAccount(ACCOUNT),
			".claude/.claude.json": buildAccount("stale@example.test"),
		});
		const users = tree({ [`u0/${LOCAL_STATE}`]: buildStore(INFO_CACHE) });
		const { CLAUDE_CONFIG_DIR: _seat, ...env } = process.env;
		const r = spawnSync("bash", [HOOK], {
			input: JSON.stringify({
				tool_input: { command: "chrome.exe https://x" },
			}),
			env: { ...env, HOME: home, BROWSER_GUARD_WINDOWS_USERS: users },
			encoding: "utf8",
			timeout: HOOK_TIMEOUT_MS,
		});
		expect(r.status).toBe(0);
		expect(r.stderr).toBe("");
		expect(
			JSON.parse(r.stdout).hookSpecificOutput.permissionDecisionReason,
		).toContain("--profile 'Profile 1'");
	});
});

describe("a command naming no trigger reads neither store", () => {
	it("allows it without touching .claude.json or Local State", () => {
		const r = run("git status", {}, ["-x"]);
		expect(r.status).toBe(0);
		expect(r.stdout).toBe("");
		expect(r.stderr).not.toContain(".claude.json");
		expect(r.stderr).not.toContain("Local State");
	});
});

describe("a payload with nothing to judge passes", () => {
	const raw = (input: string) =>
		spawnSync("bash", [HOOK], {
			input,
			encoding: "utf8",
			timeout: HOOK_TIMEOUT_MS,
		});

	it.each(["not json", "[1,2]", '"npm login"'])(
		"names %s on stderr as unjudged",
		(input) => {
			const r = raw(input);
			expect(r.status).toBe(0);
			expect(r.stdout).toBe("");
			expect(r.stderr).toBe(
				"browser-profile-guard: the hook payload is not a JSON object, so nothing is judged\n",
			);
		},
	);

	it("names a missing lib/config-dir.sh on stderr as unjudged", () => {
		const lone = path.join(tree({}), "browser-profile-guard.sh");
		fs.copyFileSync(HOOK, lone);
		const r = spawnSync("bash", [lone], {
			input: JSON.stringify({ tool_input: { command: "npm login" } }),
			encoding: "utf8",
			timeout: HOOK_TIMEOUT_MS,
		});
		expect([r.status, r.stdout, r.stderr]).toEqual([
			0,
			"",
			"browser-profile-guard: no lib/config-dir.sh beside it, so nothing is judged\n",
		]);
	});

	it("names a missing jq on stderr as unjudged", () => {
		const bin = tree({});
		fs.symlinkSync("/bin/bash", path.join(bin, "bash"));
		const r = spawnSync(path.join(bin, "bash"), [HOOK], {
			input: JSON.stringify({ tool_input: { command: "npm login" } }),
			env: { PATH: bin },
			encoding: "utf8",
			timeout: HOOK_TIMEOUT_MS,
		});
		expect([r.status, r.stdout, r.stderr]).toEqual([
			0,
			"",
			"browser-profile-guard: jq is not installed, so nothing is judged\n",
		]);
	});

	it.each([{ tool_input: {} }, { tool_input: "abc" }])(
		"passes %j, which carries no command, silently",
		(payload) => {
			const r = raw(JSON.stringify(payload));
			expect([r.status, r.stdout, r.stderr]).toEqual([0, "", ""]);
		},
	);
});

describe("malformed input ends", () => {
	it.each([
		'echo "unterminated npm login',
		"echo 'unterminated npm login",
		"cat <<EOF\nnever closed npm login",
		"echo $(unclosed npm login",
		"echo `unclosed npm login",
	])("returns a verdict for %s", (command) => {
		expect(["allow", "login-tool"]).toContain(verdict(command));
	});
});
