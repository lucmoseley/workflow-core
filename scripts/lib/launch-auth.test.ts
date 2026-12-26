// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildAuthStatusBranch } from "./auth-status-fake.ts";
import type { spawnRaw } from "./child-spawn.js";
import { writeClaudeStub } from "./claude-stub.ts";
import {
	launchAuthRefusal,
	OUT_OF_TIME,
	STATUS_TIMEOUT_MS,
} from "./launch-auth.js";
import { buildKeyHelper } from "./overflow-key.js";
import { runInProcess } from "./run-in-process.js";
import { writeCredentials, writeExpiry } from "./seat-credentials-testkit.ts";
import {
	buildTokenRefreshBranch,
	REFRESH_CALL,
	REFRESHED,
} from "./usage-probe-fake.ts";

let dir = "";
let bin = "";
let home = "";
let secrets = "";
const CLI = path.join(__dirname, "launch-auth.js");

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "launch-auth-"));
	bin = path.join(dir, "claude");
	fs.writeFileSync(bin, `#!/bin/bash\n${buildAuthStatusBranch()}\nexit 9\n`, {
		mode: 0o755,
	});
	home = path.join(dir, "home");
	secrets = path.join(dir, "secrets.env");
	vi.stubEnv("WFC_SECRETS_FILE", secrets);
	fs.mkdirSync(path.join(home, ".claude"), { recursive: true });
	vi.stubEnv("HOME", home);
});

afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});

type SpawnOpts = Parameters<typeof spawnRaw>[2];

const buildTimeoutResult = (file: string) => ({
	status: null,
	signal: "SIGKILL" as const,
	stdout: "",
	stderr: "",
	error: Object.assign(new Error(`spawnSync ${file} ETIMEDOUT`), {
		code: "ETIMEDOUT",
	}),
});

const refusal = (extra: Record<string, string> = {}, cwd = dir) =>
	launchAuthRefusal({
		bin,
		env: { PATH: process.env.PATH, HOME: home, ...extra },
		cwd,
		bg: false,
	});

describe("a plan seat", () => {
	it("admits the seat's own login", () => {
		expect(refusal()).toBeNull();
	});

	it("admits CLAUDE_CODE_OAUTH_TOKEN, the subscription's token", () => {
		expect(refusal({ CLAUDE_CODE_OAUTH_TOKEN: "t" })).toBeNull();
	});

	it.each([
		[{ ANTHROPIC_API_KEY: "k" }, "ANTHROPIC_API_KEY is set"],
		[{ ANTHROPIC_AUTH_TOKEN: "t" }, "ANTHROPIC_AUTH_TOKEN is set"],
		[
			{ CLAUDE_CODE_OAUTH_TOKEN: "t", ANTHROPIC_AUTH_TOKEN: "t" },
			"ANTHROPIC_AUTH_TOKEN is set",
		],
		[
			{ CLAUDE_CODE_OAUTH_TOKEN: "t", ANTHROPIC_API_KEY: "k" },
			"ANTHROPIC_API_KEY is set",
		],
		[{ ANTHROPIC_BASE_URL: "http://x" }, "ANTHROPIC_BASE_URL is set"],
		[{ CLAUDE_CODE_USE_BEDROCK: "1" }, "CLAUDE_CODE_USE_BEDROCK is set"],
		[{ CLAUDE_CODE_USE_VERTEX: "1" }, "CLAUDE_CODE_USE_VERTEX is set"],
		[{ CLAUDE_CODE_USE_FOUNDRY: "1" }, "CLAUDE_CODE_USE_FOUNDRY is set"],
	])("refuses under %o, naming it and the rule", (env, named) => {
		const why = refusal(env);
		expect(why).toContain(named);
		expect(why).toContain("bills the subscription seat, never per token");
		expect(why).toContain("#2236");
		expect(why).toContain(
			"Unset what set it, or launch from a shell without it. Rule:",
		);
	});

	it("refuses a project's apiKeyHelper, read from the launch's cwd", () => {
		const project = path.join(dir, "project");
		fs.mkdirSync(path.join(project, ".claude"), { recursive: true });
		fs.writeFileSync(
			path.join(project, ".claude", "settings.json"),
			JSON.stringify({ apiKeyHelper: "echo k" }),
		);
		expect(refusal({}, project)).toContain("apiKeyHelper");
		expect(refusal({}, dir)).toBeNull();
	});

	it("refuses a seat with no login, naming the login before the rule, where the it.each above names the unset remedy — #7149 (a logged-out seat was told to unset a variable)", () => {
		const why = refusal({
			WFC_FAKE_AUTH_NO_LOGIN: "1",
			CLAUDE_CONFIG_DIR: "/seats/two",
		});
		expect(why).toMatch(
			/the seat is not logged in[;,.:] sign it in with `node \S*claude-sign-in\.mts --config-dir \/seats\/two --account <its Claude account>`\. Rule:/i,
		);
		expect(why).not.toContain("Unset what set it");
	});

	it("names a blanked seat's blanking time beside the refusal (#8187)", () => {
		const seat = path.join(dir, "seats", "three");
		writeCredentials(seat, "blanked", Date.parse("2026-12-16T07:26:31Z"));
		const why = refusal({
			WFC_FAKE_AUTH_NO_LOGIN: "1",
			CLAUDE_CONFIG_DIR: seat,
		});
		expect(why).toContain(
			"the seat is not logged in: its tokens were blanked at 2026-12-16T07:26:31.000Z, the shape a rejected token refresh leaves.",
		);
		expect(why).toContain(`claude-sign-in.mts --config-dir ${seat} --account`);
	});

	it("names the default seat in the sign-in remedy where CLAUDE_CONFIG_DIR is unset", () => {
		expect(refusal({ WFC_FAKE_AUTH_NO_LOGIN: "1" })).toContain(
			"claude-sign-in.mts --config-dir ~/.claude --account",
		);
	});
});

describe("a seat whose login token is due (#8549)", () => {
	let log = "";
	const calls = () => fs.readFileSync(log, "utf8").split("\n").filter(Boolean);

	function stubDue(renews: boolean) {
		log = path.join(dir, "calls");
		writeClaudeStub(bin, [buildTokenRefreshBranch(log, { renews })], 9, log);
		writeExpiry(path.join(home, ".claude"), Date.now() - 60_000);
	}

	it("is refreshed before auth status reads it", () => {
		stubDue(true);
		expect(refusal()).toBeNull();
		expect(calls()).toEqual([REFRESH_CALL, REFRESHED, "auth status --json"]);
	});

	it("refuses the launch, and runs no auth status, where the refresh fails", () => {
		stubDue(false);
		const why = refusal();
		expect(why).toContain(
			`the login token of ${path.join(home, ".claude")} is due`,
		);
		expect(why).toContain("Launch again in a minute");
		expect(calls()).toEqual([REFRESH_CALL, REFRESHED]);
	});

	it("names a binary that cannot run, not the token (#7769)", () => {
		stubDue(false);
		fs.rmSync(bin);
		const why = refusal();
		expect(why).toContain("WFC_CLAUDE_BIN");
		expect(why).not.toContain("Launch again in a minute");
	});

	it("is left alone under a token that auth status reads in its place", () => {
		stubDue(false);
		expect(refusal({ CLAUDE_CODE_OAUTH_TOKEN: "t" })).toBeNull();
		expect(calls()).toEqual(["auth status --json"]);
	});
});

describe("an overflow seat's helper under its plan dir (#3699)", () => {
	const plan = () => path.join(home, ".claude2");
	const declarePlanOverflow = (cycleDay = 20) =>
		fs.writeFileSync(
			path.join(home, ".claude", "refill-seats"),
			`${plan()}\n${plan()} api key=K grant=200 cycle-day=${cycleDay}\n`,
		);
	const withHelper = (extra: Record<string, string>, keyVar = "K") =>
		launchAuthRefusal({
			bin,
			env: { PATH: process.env.PATH, HOME: home, ...extra },
			cwd: dir,
			settings: JSON.stringify({
				apiKeyHelper: buildKeyHelper(keyVar, secrets),
			}),
			bg: false,
		});

	it("admits the plan login and no login", () => {
		declarePlanOverflow();
		expect(withHelper({ CLAUDE_CONFIG_DIR: plan() })).toBeNull();
		expect(
			withHelper({ WFC_FAKE_AUTH_NO_LOGIN: "1", CLAUDE_CONFIG_DIR: plan() }),
		).toBeNull();
	});

	it("refuses a key already in force, which outranks the helper", () => {
		declarePlanOverflow();
		expect(
			withHelper({ ANTHROPIC_API_KEY: "k", CLAUDE_CONFIG_DIR: plan() }),
		).toContain("ANTHROPIC_API_KEY");
	});

	it("refuses through the CLI, which takes no settings", () => {
		declarePlanOverflow();
		const r = runInProcess(CLI, [], {
			env: {
				PATH: process.env.PATH,
				HOME: home,
				WFC_CLAUDE_BIN: bin,
				WFC_FAKE_AUTH_NO_LOGIN: "1",
				CLAUDE_CONFIG_DIR: plan(),
			},
		});
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("REFUSED:");
	});

	it("still refuses the key on a plain launch under the same dir", () => {
		declarePlanOverflow();
		expect(
			refusal({ ANTHROPIC_API_KEY: "k", CLAUDE_CONFIG_DIR: plan() }),
		).toContain("ANTHROPIC_API_KEY");
	});

	it("refuses a helper for a key variable no overflow line declares", () => {
		declarePlanOverflow();
		expect(withHelper({ CLAUDE_CONFIG_DIR: plan() }, "J")).toContain(
			"no declared overflow seat's",
		);
	});

	it("refuses the helper under a dir that is not its seat's", () => {
		declarePlanOverflow();
		expect(
			withHelper({ CLAUDE_CONFIG_DIR: path.join(home, ".claude3") }),
		).toContain("no declared overflow seat's");
	});

	it("refuses the helper as no declared seat where the seat file will not parse", () => {
		declarePlanOverflow(99);
		expect(
			withHelper({ WFC_FAKE_AUTH_NO_LOGIN: "1", CLAUDE_CONFIG_DIR: plan() }),
		).toContain("no declared overflow seat's");
	});

	it("still refuses ANTHROPIC_BASE_URL and a third-party provider", () => {
		declarePlanOverflow();
		expect(
			withHelper({ ANTHROPIC_BASE_URL: "http://x", CLAUDE_CONFIG_DIR: plan() }),
		).toContain("ANTHROPIC_BASE_URL");
		expect(
			withHelper({ CLAUDE_CODE_USE_VERTEX: "1", CLAUDE_CONFIG_DIR: plan() }),
		).toContain("CLAUDE_CODE_USE_VERTEX");
	});

	it("refuses any other apiKeyHelper in the settings", () => {
		declarePlanOverflow();
		expect(
			launchAuthRefusal({
				bin,
				env: { PATH: process.env.PATH, HOME: home, CLAUDE_CONFIG_DIR: plan() },
				cwd: dir,
				settings: JSON.stringify({ apiKeyHelper: "echo K" }),
				bg: false,
			}),
		).toContain("no declared overflow seat's");
	});

	it("refuses a --settings that is not inline JSON, naming it as not inline JSON", () => {
		declarePlanOverflow();
		expect(
			launchAuthRefusal({
				bin,
				env: { PATH: process.env.PATH, HOME: home, CLAUDE_CONFIG_DIR: plan() },
				cwd: dir,
				settings: "/tmp/settings.json",
				bg: false,
			}),
		).toContain("--settings is not inline JSON");
	});
});

describe("a status that will not read", () => {
	it("refuses, quoting what the binary said", () => {
		fs.writeFileSync(bin, "#!/bin/bash\necho 'unknown command' >&2\nexit 1\n");
		expect(refusal()).toContain("printed no JSON (exit 1: unknown command)");
	});

	it("refuses where the status is JSON but no object", () => {
		fs.writeFileSync(bin, "#!/bin/bash\necho null\n");
		expect(refusal()).toContain("printed no JSON (exit 0: null)");
	});

	it.each([
		["missing", () => fs.rmSync(bin), "ENOENT"],
		["not executable", () => fs.chmodSync(bin, 0o644), "EACCES"],
		[
			"under a file",
			() => {
				fs.rmSync(bin);
				fs.writeFileSync(bin, "");
				bin = path.join(bin, "claude");
			},
			"ENOTDIR",
		],
	])(
		"names a binary that is %s as unrunnable, with its own fix and no billing remedy, where a timeout below keeps the billing refusal — #7769",
		(_, breakIt, code) => {
			breakIt();
			const why = refusal();
			expect(why).toBe(
				`this model launch cannot run its claude binary \`${bin}\` (${code}). Point WFC_CLAUDE_BIN at a claude binary, or install one.`,
			);
			expect(why).not.toContain("would not bill the subscription");
			expect(why).not.toContain("Unset what set it");
		},
	);

	it("keeps the billing refusal for a spawn error past the binary's start, as a timeout is, where a missing binary above is named unrunnable — #7769", () => {
		const why = launchAuthRefusal({
			bin,
			env: { PATH: process.env.PATH, HOME: home },
			cwd: dir,
			bg: false,
			spawn: buildTimeoutResult,
		});
		expect(why).toContain(
			`this model launch would not bill the subscription: \`${bin} auth status\` failed: spawnSync ${bin} ETIMEDOUT. Unset what set it`,
		);
	});

	// guess, #8577
	const settleMs = 1000;
	const notBilled = "would not bill the subscription";
	it.each([
		[
			"in full, with no time left passed",
			undefined,
			[{ timeout: STATUS_TIMEOUT_MS, killSignal: undefined }],
			notBilled,
		],
		[
			"in full, with that much left after the token wait",
			STATUS_TIMEOUT_MS + settleMs,
			[{ timeout: STATUS_TIMEOUT_MS, killSignal: "SIGKILL" }],
			notBilled,
		],
		[
			"what the token wait left over",
			STATUS_TIMEOUT_MS,
			[{ timeout: STATUS_TIMEOUT_MS - settleMs, killSignal: "SIGKILL" }],
			OUT_OF_TIME,
		],
		["no run, with nothing left over", settleMs, [], OUT_OF_TIME],
	])(
		"gives the status read %s, and names the caller's time only where that ran out (#8577)",
		(_, leftMs, bounds, said) => {
			vi.stubEnv("WFC_STEP_MS", String(settleMs));
			const spawn = vi.fn((file: string, _args: string[], _opts: SpawnOpts) =>
				buildTimeoutResult(file),
			);
			const why = launchAuthRefusal({
				bin,
				env: { PATH: process.env.PATH, HOME: home },
				cwd: dir,
				bg: false,
				spawn,
				...(leftMs === undefined ? {} : { leftMs }),
			});
			expect(
				spawn.mock.calls.map(([, , { timeout, killSignal }]) => ({
					timeout,
					killSignal,
				})),
			).toEqual(bounds);
			expect([OUT_OF_TIME, notBilled].filter((t) => why?.includes(t))).toEqual([
				said,
			]);
		},
	);
});

describe("a --bg launch, which runs under the daemon's environment (#5607)", () => {
	const Daemon = "4242";
	let proc = "";
	beforeEach(() => {
		proc = path.join(dir, "proc");
		vi.stubEnv("WFC_PROC", proc);
	});

	const daemonWith = (env: Record<string, string>) => {
		fs.mkdirSync(path.join(proc, Daemon), { recursive: true });
		fs.writeFileSync(
			path.join(proc, Daemon, "environ"),
			Object.entries({ CLAUDE_CONFIG_DIR: "/c", ...env })
				.map(([k, v]) => `${k}=${v}\0`)
				.join(""),
		);
	};
	const bgRefusal = (extra: Record<string, string> = {}) =>
		launchAuthRefusal({
			bin,
			env: { PATH: process.env.PATH, HOME: home, ...extra },
			cwd: dir,
			bg: true,
		});

	it.each([
		[{ ANTHROPIC_API_KEY: "k" }, "ANTHROPIC_API_KEY"],
		[{ ANTHROPIC_AUTH_TOKEN: "t" }, "ANTHROPIC_AUTH_TOKEN"],
		[{ ANTHROPIC_BASE_URL: "http://x" }, "ANTHROPIC_BASE_URL"],
		[{ CLAUDE_CODE_USE_BEDROCK: "1" }, "CLAUDE_CODE_USE_BEDROCK"],
	])(
		"refuses a daemon whose environment carries %o, naming the daemon",
		(env, named) => {
			daemonWith(env);
			const why = bgRefusal({ WFC_FAKE_DAEMON: Daemon });
			expect(why).toContain(`the Claude daemon (pid ${Daemon})`);
			expect(why).toContain(`${named} set in its environment`);
			expect(why).toContain("let it idle-exit");
			expect(why).toContain("#2236");
		},
	);

	it("admits a clean daemon, and a provider flag turned off", () => {
		daemonWith({ CLAUDE_CODE_USE_VERTEX: "0" });
		expect(bgRefusal({ WFC_FAKE_DAEMON: Daemon })).toBeNull();
	});

	it("admits where no daemon runs, the launch starting one from its own env", () => {
		expect(bgRefusal()).toBeNull();
		expect(bgRefusal({ ANTHROPIC_API_KEY: "k" })).toContain(
			"ANTHROPIC_API_KEY is set",
		);
	});

	it("refuses a daemon whose environment will not read", () => {
		expect(bgRefusal({ WFC_FAKE_DAEMON: Daemon })).toContain(
			`the Claude daemon (pid ${Daemon}) this --bg launch hands its session to has an environment that will not read`,
		);
	});

	it("refuses a status that names no daemon pid, quoting it", () => {
		expect(bgRefusal({ WFC_FAKE_DAEMON_GARBLED: "1" })).toContain(
			"daemon status` named no daemon pid (exit 3: daemon: confused)",
		);
	});

	it("names a missing binary as unrunnable at the daemon probe, where a timeout keeps the daemon's remedy — #7769", () => {
		fs.rmSync(bin);
		const why = bgRefusal();
		expect(why).toContain(`cannot run its claude binary \`${bin}\` (ENOENT)`);
		expect(why).not.toContain("idle-exit");
		expect(
			launchAuthRefusal({
				bin,
				env: { PATH: process.env.PATH, HOME: home },
				cwd: dir,
				bg: true,
				spawn: buildTimeoutResult,
			}),
		).toContain(
			`\`${bin} daemon status\` failed: spawnSync ${bin} ETIMEDOUT. The daemon keeps`,
		);
	});

	it("reads no daemon on a launch that is not --bg", () => {
		daemonWith({ ANTHROPIC_API_KEY: "k" });
		expect(refusal({ WFC_FAKE_DAEMON: Daemon })).toBeNull();
	});
});
