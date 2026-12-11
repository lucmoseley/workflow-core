// @vitest-environment node
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	configDirFrom,
	configJsonFrom,
	seatConfigJsons,
	seatConfigJsonsNewestFirst,
} from "./config-dir.js";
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

const js = (fn: string, env: NodeJS.ProcessEnv) =>
	spawned(
		process.execPath,
		[
			"-e",
			`process.stdout.write(require(${JSON.stringify(path.join(LIB, "config-dir.js"))}).${fn}())`,
		],
		env,
	);

const readAll = (env: NodeJS.ProcessEnv) => ({
	js: js("configDir", env),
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

describe("configJson and config_json", () => {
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
		expect({
			js: js("configJson", env),
			sh: shell("config_json", env),
		}).toEqual({ js: want, sh: want });
	});
});

describe("configJsonFrom", () => {
	it("reads an environ's unset null as unset", () => {
		expect(configJsonFrom(null, "/h")).toBe(path.join("/h", ".claude.json"));
	});

	it("joins a set value even where it names the default dir, as Claude Code does (#7553)", () => {
		expect(configJsonFrom("/h/.claude", "/h")).toBe("/h/.claude/.claude.json");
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

describe("seatConfigJsons (#7717)", () => {
	it("names both files a default-seat session may write, for the dir and an unset value", () => {
		const both = ["/h/.claude.json", "/h/.claude/.claude.json"];
		expect(seatConfigJsons("/h/.claude", "/h")).toEqual(both);
		expect(seatConfigJsons(null, "/h")).toEqual(both);
	});

	it("names only a named seat's own file", () => {
		expect(seatConfigJsons("/h/.claude2", "/h")).toEqual([
			"/h/.claude2/.claude.json",
		]);
	});
});

describe("seatConfigJsonsNewestFirst (#7717)", () => {
	let home: string;
	afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

	it("orders the default seat's files by when each was written", () => {
		home = fs.mkdtempSync(path.join(os.tmpdir(), "config-dir-"));
		const bare = path.join(home, ".claude.json");
		const inner = path.join(home, ".claude", ".claude.json");
		fs.mkdirSync(path.dirname(inner));
		fs.writeFileSync(bare, "{}");
		fs.writeFileSync(inner, "{}");
		fs.utimesSync(inner, 1, 1);
		const seat = path.join(home, ".claude");
		expect(seatConfigJsonsNewestFirst(seat, home)).toEqual([bare, inner]);
		fs.utimesSync(bare, 0, 0);
		expect(seatConfigJsonsNewestFirst(seat, home)).toEqual([inner, bare]);
	});
});
