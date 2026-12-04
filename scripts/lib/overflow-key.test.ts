// @vitest-environment node

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { launchAuthRefusal } from "./launch-auth.js";
import {
	buildChildLaunch,
	buildKeyHelper,
	buildOverflowLaunch,
} from "./overflow-key.js";

const KEY = "sk-fake-overflow-key";
let dir = "";
let secrets = "";

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "overflow key '"));
	secrets = path.join(dir, "secrets.env");
	fs.writeFileSync(secrets, `OTHER=sk-fake-other\nWFC_K=${KEY}\n`);
});

afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});

const runHelper = (keyVar: string, file = secrets) =>
	spawnSync("sh", ["-c", buildKeyHelper(keyVar, file)], {
		encoding: "utf8",
		env: { PATH: process.env.PATH },
	});

describe("the key helper", () => {
	it("prints the key from the secrets file", () => {
		const r = runHelper("WFC_K");
		expect(r.status).toBe(0);
		expect(r.stdout).toBe(`${KEY}\n`);
	});

	it("reads the file at call time, not at launch", () => {
		const command = buildKeyHelper("WFC_K", secrets);
		fs.writeFileSync(secrets, "WFC_K=sk-fake-rotated\n");
		expect(spawnSync("sh", ["-c", command], { encoding: "utf8" }).stdout).toBe(
			"sk-fake-rotated\n",
		);
	});

	it("never reads the key from the caller's environment", () => {
		const r = spawnSync("sh", ["-c", buildKeyHelper("WFC_UNSET", secrets)], {
			encoding: "utf8",
			env: { PATH: process.env.PATH, WFC_UNSET: "sk-fake-from-env" },
		});
		expect(r.status).not.toBe(0);
		expect(r.stdout).toBe("");
	});

	it("fails on a missing variable, naming it and printing no value", () => {
		const r = runHelper("WFC_MISSING");
		expect(r.status).toBe(1);
		expect(r.stdout).toBe("");
		expect(r.stderr).toContain("WFC_MISSING is not set in");
		expect(r.stderr).toMatch(
			/set it with `node \S*write-secret\.js WFC_MISSING`/,
		);
		expect(r.stderr).toContain("write-secret.js WFC_MISSING");
		expect(r.stdout + r.stderr).not.toContain("sk-fake");
	});

	it("fails on a missing file, naming the variable and printing no value", () => {
		const r = runHelper("WFC_K", path.join(dir, "absent.env"));
		expect(r.status).toBe(1);
		expect(r.stdout).toBe("");
		expect(r.stderr).toContain("to read WFC_K from");
		expect(r.stdout + r.stderr).not.toContain("sk-fake");
	});
});

describe("buildOverflowLaunch, the launch's `--settings` and stripped environment (#3701)", () => {
	beforeEach(() => vi.stubEnv("WFC_SECRETS_FILE", secrets));
	afterEach(() => vi.unstubAllEnvs());

	it("builds the JSON whose helper prints the key, and drops every key and the caller's session id from the child's environment", () => {
		const env = {
			ANTHROPIC_API_KEY: "sk-a",
			WFC_K: "sk-b",
			CLAUDE_CODE_SESSION_ID: "the-caller",
			KEEP: "1",
		};
		const built = buildOverflowLaunch("WFC_K", env);
		if (!("settings" in built)) throw new Error(built.why);
		const { apiKeyHelper } = JSON.parse(built.settings);
		expect(apiKeyHelper).toBe(buildKeyHelper("WFC_K", secrets));
		expect(built.settings).not.toContain("sk-fake");
		expect(built.unset).toEqual([
			"ANTHROPIC_API_KEY",
			"WFC_K",
			"CLAUDE_CODE_SESSION_ID",
		]);
		expect(built.env).toEqual({ KEEP: "1" });
		expect(env.WFC_K).toBe("sk-b");
	});

	it("refuses a missing variable before any launch, naming it and holding no value", () => {
		const built = buildOverflowLaunch("WFC_MISSING", {});
		if (!("why" in built)) throw new Error("built settings for a missing key");
		expect(built.why).toContain("WFC_MISSING is not set in");
		expect(built.why).toMatch(
			/set it with `node \S*write-secret\.js WFC_MISSING`/,
		);
		expect(built.why).not.toContain("sk-fake");
	});
});

describe("buildChildLaunch, an overflow job's child on its seat (#6819)", () => {
	let seat = "";
	beforeEach(() => {
		const home = path.join(dir, "home");
		seat = path.join(home, ".claude2");
		fs.mkdirSync(path.join(home, ".claude"), { recursive: true });
		fs.mkdirSync(seat);
		fs.writeFileSync(
			path.join(home, ".claude", "refill-seats"),
			"~/.claude2\n~/.claude2 api key=WFC_K grant=200 cycle-day=20\n",
		);
		vi.stubEnv("HOME", home);
		vi.stubEnv("WFC_SECRETS_FILE", secrets);
	});
	afterEach(() => vi.unstubAllEnvs());

	it("adds nothing off an overflow job", () => {
		const env = { KEEP: "1" };
		expect(buildChildLaunch(seat, env)).toEqual({ env });
	});

	it("hands the job's key helper to a child on the job's own seat, dropping the session id", () => {
		const built = buildChildLaunch(seat, {
			WFC_OVERFLOW_KEY_VAR: "WFC_K",
			CLAUDE_CODE_SESSION_ID: "the-job",
		});
		if (!("settings" in built) || built.settings === undefined)
			throw new Error(JSON.stringify(built));
		expect(JSON.parse(built.settings).apiKeyHelper).toBe(
			buildKeyHelper("WFC_K", secrets),
		);
		expect(built.env).toEqual({ WFC_OVERFLOW_KEY_VAR: "WFC_K" });
	});

	it("builds settings launch-auth admits on a seat that reads no login", () => {
		const built = buildChildLaunch(seat, { WFC_OVERFLOW_KEY_VAR: "WFC_K" });
		if ("why" in built) throw new Error(built.why);
		const buildStatusRun = () => ({
			status: 0,
			stdout: JSON.stringify({ authMethod: "none" }),
			stderr: "",
		});
		expect(
			launchAuthRefusal({
				bin: "claude",
				env: { ...built.env, CLAUDE_CONFIG_DIR: seat },
				cwd: dir,
				settings: built.settings,
				bg: false,
				spawn: buildStatusRun as never,
			}),
		).toBeNull();
	});

	it("refuses a key no overflow seat declares", () => {
		const built = buildChildLaunch(seat, { WFC_OVERFLOW_KEY_VAR: "WFC_NONE" });
		expect(built).toEqual({ why: "no overflow seat has key=WFC_NONE" });
	});

	it("leaves a child on another seat to that seat's login", () => {
		const other = path.join(dir, "home", ".claude3");
		const env = { WFC_OVERFLOW_KEY_VAR: "WFC_K" };
		expect(buildChildLaunch(other, env)).toEqual({ env });
	});
});
