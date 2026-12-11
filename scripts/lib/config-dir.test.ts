// @vitest-environment node
import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { configDirFrom } from "./config-dir.js";
import { keptSpawn } from "./kept-spawn.js";
import { shellQuote } from "./sh-quote.mts";

const LIB = __dirname;
const PASSWD_HOME = os.userInfo().homedir;

const shell = (fn: string, env: NodeJS.ProcessEnv) => {
	const r = spawnSync(
		"bash",
		[
			"-c",
			`set -u; source ${shellQuote(path.join(LIB, "config-dir.sh"))}; ${fn} dir; printf '%s' "$dir"`,
		],
		{ env, encoding: "utf8" },
	);
	expect(r.status, r.stderr).toBe(0);
	return r.stdout;
};

const spawned = (bin: string, args: string[], env: NodeJS.ProcessEnv) => {
	const r = keptSpawn("boundary").spawnSync(bin, args, {
		env,
		encoding: "utf8",
	});
	expect(r.status, r.stderr).toBe(0);
	return r.stdout;
};

const readAll = (env: NodeJS.ProcessEnv) => ({
	js: spawned(
		process.execPath,
		[
			"-e",
			`process.stdout.write(require(${JSON.stringify(path.join(LIB, "config-dir.js"))}).configDir())`,
		],
		env,
	),
	sh: shell("config_dir", env),
	py: spawned(
		"python3",
		[
			"-I",
			"-c",
			`import sys; sys.path.insert(0, ${JSON.stringify(LIB)}); from config_dir import config_dir; sys.stdout.write(config_dir())`,
		],
		env,
	),
});

const base = { PATH: process.env.PATH ?? "/usr/bin:/bin" };

describe("configDir, config_dir.sh and config_dir.py", () => {
	it.each([
		[
			"names CLAUDE_CONFIG_DIR verbatim when set",
			{ ...base, HOME: "/h", CLAUDE_CONFIG_DIR: "/c" },
			"/c",
		],
		[
			"falls back to $HOME/.claude when unset",
			{ ...base, HOME: "/h" },
			"/h/.claude",
		],
		[
			"reads an empty CLAUDE_CONFIG_DIR as unset, as Claude Code 2.1.341 does (#7387)",
			{ ...base, HOME: "/h", CLAUDE_CONFIG_DIR: "" },
			"/h/.claude",
		],
		[
			"falls back to the password database's home when HOME is unset too",
			base,
			path.join(PASSWD_HOME, ".claude"),
		],
		[
			"takes an empty HOME as os.homedir() does, a relative .claude",
			{ ...base, HOME: "" },
			".claude",
		],
	])("%s", (_case, env, want) => {
		expect(readAll(env)).toEqual({ js: want, sh: want, py: want });
	});
});

describe("config_json", () => {
	it.each([
		[
			"sits inside a named config dir",
			{ ...base, HOME: "/h", CLAUDE_CONFIG_DIR: "/c" },
			"/c/.claude.json",
		],
		[
			"sits beside the default config dir when CLAUDE_CONFIG_DIR is unset",
			{ ...base, HOME: "/h" },
			"/h/.claude.json",
		],
		[
			"sits beside the default config dir when CLAUDE_CONFIG_DIR is empty",
			{ ...base, HOME: "/h", CLAUDE_CONFIG_DIR: "" },
			"/h/.claude.json",
		],
	])("%s", (_case, env, want) => {
		expect(shell("config_json", env)).toBe(want);
	});
});

describe("configDirFrom", () => {
	it("reads an environ's unset null and an empty value alike, as unset", () => {
		expect(configDirFrom(null)).toBe(path.join(os.homedir(), ".claude"));
		expect(configDirFrom("")).toBe(path.join(os.homedir(), ".claude"));
	});

	it("resolves an unset value under the home it is given", () => {
		expect(configDirFrom(undefined, "/h")).toBe(path.join("/h", ".claude"));
		expect(configDirFrom("/c", "/h")).toBe("/c");
	});
});
