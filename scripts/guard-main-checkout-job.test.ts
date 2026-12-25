// @vitest-environment node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { decide } from "./guard-main-checkout-job.js";
import {
	buildRmBranch,
	type RmKind,
	writeLaunchAnswer,
} from "./lib/bg-launch-fake.ts";
import { buildBgBranch, writeClaudeStub } from "./lib/claude-stub.ts";
import { defineTemplate } from "./lib/git-fixture.ts";
import { STATUS_TIMEOUT_MS } from "./lib/launch-auth.js";
import { runInProcess } from "./lib/run-in-process.js";
import { SETTLE_TIMEOUT_MS } from "./lib/seat-token.mts";
import { shellQuote } from "./lib/sh-quote.mts";

const SCRIPT = path.resolve(__dirname, "guard-main-checkout-job.js");
const CLAUDE_TIMEOUT_MS = 60_000;
const NODE_START_MS = 10_000;
const LAUNCH_ROOM_MS =
	2 * CLAUDE_TIMEOUT_MS +
	2 * STATUS_TIMEOUT_MS +
	SETTLE_TIMEOUT_MS +
	NODE_START_MS;

let tmp: string;
let main: string;
let seat: string;
let jobDir: string;
let calls: string;
let fakeClaude: string;

const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

const RECORD = {
	intent: "/implement 4340",
	name: "implement-4340",
	respawnFlags: ["--agent", "claude", "--model", "claude-opus-5-5[1m]"],
	daemonShort: "0b42764c",
	sessionId: "0b42764c-6d71-45ce-b78a-d6773460aead",
	providerEnv: { WFC_PROBE_PROVIDER: "carried" },
};

const CALL_LOGGER = `const fs = require("node:fs");
fs.appendFileSync(process.env.FAKE_CALLS, JSON.stringify({
	args: process.argv.slice(2), cwd: process.cwd(),
	configDir: process.env.CLAUDE_CONFIG_DIR ?? null,
	jobDir: process.env.CLAUDE_JOB_DIR ?? null,
	sessionId: process.env.CLAUDE_CODE_SESSION_ID ?? null,
	provider: process.env.WFC_PROBE_PROVIDER ?? null,
}) + "\\n");
`;

const writeFakeClaude = ({
	bgFail,
	rm = "ok",
}: {
	bgFail?: string;
	rm?: RmKind;
} = {}) => {
	const logger = path.join(tmp, "claude-call-logger.js");
	fs.writeFileSync(logger, CALL_LOGGER);
	writeClaudeStub(fakeClaude, [
		`FAKE_CALLS=${shellQuote(calls)} ${shellQuote(process.execPath)} ${shellQuote(logger)} "$@"`,
		buildBgBranch({
			...writeLaunchAnswer(tmp, "1a2b3c4d"),
			onLaunch: bgFail ? `printf '%s' ${shellQuote(bgFail)} >&2; exit 1` : "",
		}),
		buildRmBranch(rm),
	]);
};

const writeRecord = (record: object) => {
	fs.mkdirSync(jobDir, { recursive: true });
	fs.writeFileSync(path.join(jobDir, "state.json"), JSON.stringify(record));
};

const run = (
	payload: object,
	env: Record<string, string | undefined> = {},
	cwd = main,
) =>
	runInProcess(SCRIPT, [], {
		cwd,
		stdin: JSON.stringify(payload),
		env: {
			...process.env,
			CLAUDE_PROJECT_DIR: main,
			CLAUDE_JOB_DIR: jobDir,
			CLAUDE_CODE_SESSION_ID: RECORD.sessionId,
			CLAUDE_CONFIG_DIR: path.join(tmp, "some-other-plan"),
			WFC_CLAUDE_BIN: fakeClaude,
			WFC_NPM: path.join(tmp, "npm"),
			WFC_MODULES: "",
			...env,
		},
	});

const buildStartup = (cwd = main) => ({
	session_id: RECORD.sessionId,
	hook_event_name: "SessionStart",
	source: "startup",
	cwd,
});

const readCalls = () =>
	fs.existsSync(calls)
		? fs
				.readFileSync(calls, "utf8")
				.split("\n")
				.filter(Boolean)
				.map((l) => JSON.parse(l))
		: [];

const worktrees = () => path.join(main, ".claude", "worktrees");
const cutNames = () =>
	fs.existsSync(worktrees())
		? fs.readdirSync(worktrees()).filter((n) => !n.startsWith("."))
		: [];

const seeded = defineTemplate((root) => {
	const origin = path.join(root, "origin.git");
	const clone = path.join(root, "main");
	git(root, "init", "-q", "--bare", "-b", "main", origin);
	git(root, "clone", "-q", origin, clone);
	git(clone, "config", "user.email", "t@t");
	git(clone, "config", "user.name", "t");
	for (const [name, text] of Object.entries({
		".gitignore": "/node_modules\n.claude/worktrees/\n",
		"package.json": "{}\n",
		"package-lock.json": "lock-1\n",
	}))
		fs.writeFileSync(path.join(clone, name), text);
	git(clone, "add", "-A");
	git(clone, "commit", "-qm", "seed");
	git(clone, "push", "-q", "origin", "HEAD:main");
});

beforeEach(() => {
	tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "mcjob-")));
	seeded.instantiate(tmp);
	main = path.join(tmp, "main");
	seat = path.join(tmp, "seat");
	jobDir = path.join(seat, "jobs", RECORD.daemonShort);
	calls = path.join(tmp, "claude-calls");
	fakeClaude = path.join(tmp, "claude");
	writeFakeClaude();
	fs.writeFileSync(
		path.join(tmp, "npm"),
		`#!/bin/sh\nmkdir node_modules && pwd >> ${shellQuote(path.join(tmp, "npm-calls"))}\n`,
	);
	fs.chmodSync(path.join(tmp, "npm"), 0o755);
	writeRecord(RECORD);
});

afterEach(() => {
	if (fs.existsSync(tmp)) execFileSync("chmod", ["-R", "u+w", tmp]);
	fs.rmSync(tmp, { recursive: true, force: true });
});

it("relaunches a job started in the main checkout in a worktree cut for its prompt, on its own plan, then removes the original", () => {
	const r = run(buildStartup());

	expect(r.status, r.stderr).toBe(0);
	expect(r.stdout).toBe("");
	const [name] = cutNames();
	expect(name).toMatch(/^implement-4340-[0-9a-f]{6}$/);
	const dir = path.join(worktrees(), name);
	expect(git(dir, "rev-parse", "HEAD")).toBe(
		git(main, "rev-parse", "origin/main"),
	);
	const [launch, removal] = readCalls();
	expect(launch).toEqual({
		args: ["--bg", ...RECORD.respawnFlags, "--", RECORD.intent],
		cwd: dir,
		configDir: seat,
		jobDir: null,
		sessionId: null,
		provider: "carried",
	});
	expect(removal.args).toEqual(["rm", RECORD.daemonShort]);
	expect(readCalls()).toHaveLength(2);
});

it("leaves alone an interactive session, a job already in a worktree, and a compaction", () => {
	expect(run(buildStartup(), { CLAUDE_JOB_DIR: undefined }).status).toBe(0);
	expect(run({ ...buildStartup(), source: "compact" }).status).toBe(0);
	expect(readCalls()).toEqual([]);
	expect(cutNames()).toEqual([]);

	const linked = path.join(worktrees(), "already-here");
	git(main, "worktree", "add", "-q", "--detach", linked, "HEAD");
	expect(run(buildStartup(linked), {}, linked).status).toBe(0);
	expect(readCalls()).toEqual([]);
	expect(cutNames()).toEqual(["already-here"]);
});

const paste = (name: string, under = jobDir) => {
	const file = path.join(under, "tmp", name);
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, `bytes of ${name}`);
	return file;
};

const carriedPath = (name: string) =>
	path.join(
		worktrees(),
		cutNames()[0],
		".claude",
		"tmp",
		"attachments",
		RECORD.daemonShort,
		"tmp",
		name,
	);

it("carries each file the prompt names in the job's directory into the worktree, since removing the original deletes that directory (#4750)", () => {
	const a = paste("pasted-9f0c82a3.png");
	const b = paste("pasted-1d2e3f40.png");
	writeRecord({ ...RECORD, intent: `/wayfinder why? ${a} and (see ${b}).` });

	const r = run(buildStartup());

	expect(r.status, r.stderr).toBe(0);
	expect(r.stdout).toBe("");
	expect(fs.readFileSync(carriedPath("pasted-1d2e3f40.png"), "utf8")).toBe(
		"bytes of pasted-1d2e3f40.png",
	);
	const [launch, removal] = readCalls();
	expect(launch.args.at(-1)).toBe(
		`/wayfinder why? ${carriedPath("pasted-9f0c82a3.png")} and (see ${carriedPath("pasted-1d2e3f40.png")}).`,
	);
	expect(removal.args).toEqual(["rm", RECORD.daemonShort]);
});

it("carries a file the prompt names through a symlinked spelling of the job's directory (#4750)", () => {
	const linkedSeat = path.join(tmp, "seat-link");
	fs.symlinkSync(seat, linkedSeat);
	const linkedJob = path.join(linkedSeat, "jobs", RECORD.daemonShort);
	paste("pasted-9f0c82a3.png");
	const named = path.join(linkedJob, "tmp", "pasted-9f0c82a3.png");
	writeRecord({ ...RECORD, intent: `/wayfinder why? ${named}` });

	const r = run(buildStartup(), { CLAUDE_JOB_DIR: linkedJob });

	expect(r.status, r.stderr).toBe(0);
	const [launch] = readCalls();
	expect(launch.args.at(-1)).toBe(
		`/wayfinder why? ${carriedPath("pasted-9f0c82a3.png")}`,
	);
});

it("relaunches nothing where a file the prompt names will not copy, so removal never deletes it (#4750)", () => {
	const shots = path.join(jobDir, "tmp", "shots");
	fs.mkdirSync(shots, { recursive: true });
	writeRecord({ ...RECORD, intent: `/wayfinder why? ${shots}` });

	const r = run(buildStartup());

	expect(r.status, r.stderr).toBe(0);
	const told = JSON.parse(r.stdout).hookSpecificOutput.additionalContext;
	expect(told).toContain(`carrying ${shots} out of its job directory failed`);
	expect(told).toContain(
		`Bash \`cd ${path.join(worktrees(), cutNames()[0])}\``,
	);
	expect(readCalls()).toEqual([]);
});

it.each([
	["a file that is gone", () => path.join(jobDir, "tmp", "pasted-gone.png")],
	[
		"a path that climbs out of the job's directory",
		() => {
			fs.writeFileSync(path.join(seat, "outside.txt"), "x");
			return `${jobDir}/../../outside.txt`;
		},
	],
])(
	"relaunches with %s named as it was, since removal cannot delete it (#4750)",
	(_, named) => {
		const file = named();
		writeRecord({ ...RECORD, intent: `/wayfinder why? ${file}` });

		const r = run(buildStartup());

		expect(r.status, r.stderr).toBe(0);
		const [launch] = readCalls();
		expect(launch.args.at(-1)).toBe(`/wayfinder why? ${file}`);
	},
);

it("tells the session to work in the cut worktree where the relaunch fails, and removes nothing", () => {
	writeFakeClaude({ bgFail: "daemon unreachable" });
	const r = run(buildStartup());

	expect(r.status, r.stderr).toBe(0);
	const [name] = cutNames();
	const dir = path.join(worktrees(), name);
	const told = JSON.parse(r.stdout).hookSpecificOutput;
	expect(told.hookEventName).toBe("SessionStart");
	expect(told.additionalContext).toContain(
		"and its relaunch in its own worktree failed: daemon unreachable",
	);
	expect(told.additionalContext).toContain(`Bash \`cd ${dir}\``);
	expect(readCalls().map((c) => c.args[0])).toEqual(["--bg"]);
});

const DAEMON = "4242";
const daemonWith = (env: Record<string, string>) => {
	const proc = path.join(tmp, "proc");
	fs.mkdirSync(path.join(proc, DAEMON), { recursive: true });
	fs.writeFileSync(
		path.join(proc, DAEMON, "environ"),
		Object.entries(env)
			.map(([k, v]) => `${k}=${v}\0`)
			.join(""),
	);
	return { WFC_PROC: proc, WFC_FAKE_DAEMON: DAEMON };
};

it.each([
	[
		"the daemon it hands the job to has an API key set (#5648)",
		() => daemonWith({ ANTHROPIC_API_KEY: "k" }),
		`the Claude daemon (pid ${DAEMON}) this --bg launch hands its session to has ANTHROPIC_API_KEY set`,
	],
	[
		"its own flags carry an apiKeyHelper no overflow seat declares (#5648)",
		() => {
			writeRecord({
				...RECORD,
				respawnFlags: [
					...RECORD.respawnFlags,
					"--settings",
					JSON.stringify({ apiKeyHelper: "echo k" }),
				],
			});
			return {};
		},
		"an apiKeyHelper in --settings is in force",
	],
	[
		"its own flags carry that helper in a --settings= flag (#5648)",
		() => {
			writeRecord({
				...RECORD,
				respawnFlags: [
					...RECORD.respawnFlags,
					`--settings=${JSON.stringify({ apiKeyHelper: "echo k" })}`,
				],
			});
			return {};
		},
		"an apiKeyHelper in --settings is in force",
	],
])(
	"relaunches nothing where %s, and tells the session the refusal and to work in the cut worktree",
	(_, setUp, why) => {
		const r = run(buildStartup(), setUp());

		expect(r.status, r.stderr).toBe(0);
		const told = JSON.parse(r.stdout).hookSpecificOutput.additionalContext;
		expect(told).toContain(
			"and its relaunch in its own worktree failed: this model launch would not bill the subscription",
		);
		expect(told).toContain(why);
		expect(told).toContain(
			`Bash \`cd ${path.join(worktrees(), cutNames()[0])}\``,
		);
		expect(readCalls()).toEqual([]);
	},
);

it.each([
	["the daemon's environment bills the seat", false],
	["the job's --settings flag sets no apiKeyHelper", true],
])(
	"relaunches and removes the original where %s (#5648)",
	(_, withSettings) => {
		const settings = ["--settings", JSON.stringify({ model: "m" })];
		if (withSettings)
			writeRecord({
				...RECORD,
				respawnFlags: [...RECORD.respawnFlags, ...settings],
			});
		const r = run(buildStartup(), daemonWith({ CLAUDE_CONFIG_DIR: seat }));

		expect(r.status, r.stderr).toBe(0);
		expect(r.stdout).toBe("");
		const [launch, removal] = readCalls();
		expect(launch.args).toEqual([
			"--bg",
			...RECORD.respawnFlags,
			...(withSettings ? settings : []),
			"--",
			RECORD.intent,
		]);
		expect(removal.args).toEqual(["rm", RECORD.daemonShort]);
	},
);

it("tells the original to end at once where it cannot be removed after its copy started", () => {
	writeFakeClaude({ rm: "noJob" });
	const r = run(buildStartup());

	expect(r.status, r.stderr).toBe(0);
	const told = JSON.parse(r.stdout).hookSpecificOutput.additionalContext;
	expect(told).toMatch(
		new RegExp(
			`Removing this original copy failed \\([^)]*${RECORD.daemonShort}`,
		),
	);
	expect(told).toContain("end this turn at once");
});

it.each([
	["a resumed job", "resume", RECORD],
	["a job with no prompt", "startup", { ...RECORD, intent: "" }],
])(
	"cuts a worktree for %s and tells it to work there, relaunching nothing",
	(_, source, record) => {
		writeRecord(record);
		const r = run({ ...buildStartup(), source });

		expect(r.status, r.stderr).toBe(0);
		const [name] = cutNames();
		const told = JSON.parse(r.stdout).hookSpecificOutput.additionalContext;
		expect(told).toContain(
			"is not relaunched, so a worktree is cut for it at ",
		);
		expect(told).toContain(`Bash \`cd ${path.join(worktrees(), name)}\``);
		expect(readCalls()).toEqual([]);
	},
);

it("launches nothing where the cut leaves too little of the hook's timeout for both claude calls", () => {
	const made: string[] = [];
	const buildIo = (msLeft: number) => ({
		job: () => ({ root: "/r", intent: "x" }),
		cut: () => "/r/.claude/worktrees/x-1",
		msLeft: () => msLeft,
		carry: () => "x",
		launch: () => {
			made.push("launch");
			return { ok: true, output: "" };
		},
		remove: () => {
			made.push("rm");
			return { ok: true, output: "" };
		},
	});

	const late = decide("startup", buildIo(LAUNCH_ROOM_MS - 1) as never);
	expect(late && "context" in late && late.context).toContain(
		"was cut too late to relaunch the job there.",
	);
	expect(made).toEqual([]);
	expect(decide("startup", buildIo(LAUNCH_ROOM_MS) as never)).toBeNull();
	expect(made).toEqual(["launch", "rm"]);
});

it("tells the session to cut its own worktree where the cut throws", () => {
	const told = decide("startup", {
		job: () => ({ root: "/r", intent: "x" }),
		cut: () => {
			throw new Error("fetch refused");
		},
	} as never);

	expect(told && "context" in told && told.context).toContain(
		"and cutting its own worktree failed: fetch refused",
	);
});

it("is registered for the cut's own bounds summed, 1200 s", () => {
	const hooks = JSON.parse(
		fs.readFileSync(
			path.resolve(__dirname, "../self-plugin/hooks/hooks.json"),
			"utf8",
		),
	).hooks.SessionStart.flatMap(
		(g: { hooks: { command: string; timeout: number }[] }) => g.hooks,
	);
	const mine = hooks.filter((h: { command: string }) =>
		h.command.includes("guard-main-checkout-job.js"),
	);
	expect(mine.map((h: { timeout: number }) => h.timeout)).toEqual([1200]);
});

it("fails open on a payload it cannot read", () => {
	const r = runInProcess(SCRIPT, [], {
		cwd: main,
		stdin: "not json",
		env: { ...process.env, CLAUDE_JOB_DIR: jobDir },
	});

	expect(r.status).toBe(0);
	expect(r.stdout).toBe("");
});
