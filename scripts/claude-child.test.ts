// @vitest-environment node
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readProcStartOf } from "./lib/arbiter-proc.js";
import {
	ADMITTED_AUTH,
	buildAuthStatusBranch,
	REFUSED_AUTH,
	writeSeatHelper,
} from "./lib/auth-status-fake.ts";
import {
	CLOSE_PROMPT,
	chromeStandingLines,
	TRIM_PROMPT,
} from "./lib/chrome-child.js";
import { buildTabContext, buildToolResultRow } from "./lib/chrome-rows-fake.ts";
import { writeClaudeStub } from "./lib/claude-stub.ts";
import {
	desktopLimits,
	desktopOutcome,
	desktopStandingLines,
} from "./lib/desktop-child.mts";
import { emptySummary } from "./lib/desktop-helper.mts";
import { writeDesktopPowershell } from "./lib/desktop-powershell-fake.ts";
import {
	installJudgeFake,
	type JudgeFakePlan,
	readJudgeCalls,
} from "./lib/gate-judge-fake.ts";
import { JUDGE_ARGS, JUDGE_TIMEOUT_EXIT } from "./lib/gate-judge-mode.js";
import {
	buildHeadlessBranch,
	buildResultRow,
	readHeadlessCalls,
	readStreamEvents,
	writeHeadlessFake,
} from "./lib/headless-run-fake.ts";
import { keptSpawn } from "./lib/kept-spawn.js";

const judgeFake = installJudgeFake();

const SCRIPT = path.resolve(__dirname, "claude-child.js");

let dir = "";
let seat = "";

const callsLog = () => path.join(dir, "calls.jsonl");

const writeStub = (exit = 0) =>
	writeClaudeStub(path.join(dir, "claude"), [
		buildHeadlessBranch(
			writeHeadlessFake(path.join(dir, "claude-p"), {
				log: callsLog(),
				mode: "end",
				text: "child said hello\n",
				exit,
			}),
		),
	]);

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "claude-child-"));
	seat = path.join(dir, ".claude");
	fs.mkdirSync(seat);
	writeStub();
});

afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});

const buildRunEnv = (extra: Record<string, string>) => ({
	...process.env,
	CLAUDE_CONFIG_DIR: seat,
	CLAUDE_PROJECT_DIR: dir,
	WFC_CLAUDE_CONFIG_A: path.join(dir, ".claude"),
	WFC_CLAUDE_CONFIG_B: path.join(dir, ".claude2"),
	WFC_CLAUDE_CONFIG_C: path.join(dir, ".claude3"),
	WFC_CLAUDE_BIN: path.join(dir, "claude"),
	WFC_USER_MANAGER: "no",
	WFC_CHROME_EXE: path.join(dir, "absent-browser"),
	...extra,
});

const run = (
	args: string[],
	extra: Record<string, string> = {},
	input?: string,
) =>
	keptSpawn("fd").spawnSync(process.execPath, [SCRIPT, ...args], {
		encoding: "utf8",
		input,
		env: buildRunEnv(extra),
	});

const buildOverflowJobEnv = (jobSeat = "~/.claude") => {
	fs.writeFileSync(
		path.join(seat, "refill-seats"),
		`${jobSeat}\n${jobSeat} api key=WFC_K grant=200 cycle-day=20\n`,
	);
	const secrets = path.join(dir, "secrets.env");
	fs.writeFileSync(secrets, "WFC_K=sk-fake-overflow-key\n");
	return {
		HOME: dir,
		WFC_SECRETS_FILE: secrets,
		WFC_OVERFLOW_KEY_VAR: "WFC_K",
		WFC_FAKE_AUTH_NO_LOGIN: "1",
	};
};

const OVERFLOW_REFUSAL =
	/is this overflow job's seat \(key=WFC_K\), and `claude auth status` there reads authMethod "none"/;

const NOW = "2026-11-17T12:00:00.000Z";

const CLOSED_ROW = buildToolResultRow(
	"Closed tab 8. Group is now empty (auto-removed).",
);

const findFile = (root: string, name: string): string => {
	const hit = (fs.readdirSync(root, { recursive: true }) as string[]).find(
		(f) => path.basename(f) === name,
	);
	if (!hit) throw new Error(`no ${name} under ${root}`);
	return path.join(root, hit);
};

const readSeen = () => {
	const [seen] = readHeadlessCalls(callsLog());
	if (!seen) throw new Error("the child was never launched");
	return seen;
};
const launched = () => readHeadlessCalls(callsLog()).length > 0;

describe("usage", () => {
	it("runs /usage on the named seat, approving no tool", () => {
		const r = run(["usage", "--config-dir", seat]);
		expect(r.status).toBe(0);
		expect(r.stdout).toBe("child said hello\n");
		expect(readSeen().argv).toEqual([
			"-p",
			"/usage",
			"--permission-mode",
			"manual",
		]);
		expect(readSeen().env.CLAUDE_CONFIG_DIR).toBe(seat);
	});

	it("passes on the child's exit status", () => {
		writeStub(3);
		expect(run(["usage", "--config-dir", seat]).status).toBe(3);
	});

	it("refuses a binary that cannot answer for its auth, naming the cached reading", () => {
		const r = run(["usage", "--config-dir", seat], {
			WFC_CLAUDE_BIN: path.join(dir, "missing"),
		});
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("auth status` failed");
		expect(r.stderr).toContain("allowance.js --config-dir");
	});

	it("names the cached reading where the child cannot start", () => {
		const vanishing = path.join(dir, "vanishing");
		fs.writeFileSync(
			vanishing,
			`#!/bin/bash\nif [ "$1" = "auth" ]; then rm -- "$0"; fi\n${buildAuthStatusBranch()}\n`,
			{ mode: 0o755 },
		);
		const r = run(["usage", "--config-dir", seat], {
			WFC_CLAUDE_BIN: vanishing,
		});
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("the child did not finish");
		expect(r.stderr).toContain("allowance.js --config-dir");
	});
});

describe("chrome", () => {
	const SessionRe =
		/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
	const eventsLog = () => path.join(dir, "events.jsonl");
	const store = () => path.join(seat, "chrome-children");
	const records = () =>
		fs.existsSync(store())
			? fs.readdirSync(store()).filter((n) => n.endsWith(".json"))
			: [];
	const readStoredRecord = (id: string) =>
		JSON.parse(fs.readFileSync(path.join(store(), `${id}.json`), "utf8"));

	const prompt = () => {
		const f = path.join(dir, "prompt.md");
		fs.writeFileSync(f, "Read example.com and report.\n");
		return f;
	};

	const writeTurns = (
		turns: Record<string, unknown>[][],
		over: Partial<Parameters<typeof writeHeadlessFake>[1]> = {},
	) =>
		writeClaudeStub(path.join(dir, "claude"), [
			buildHeadlessBranch(
				writeHeadlessFake(path.join(dir, "claude-p"), {
					log: callsLog(),
					mode: "stream",
					events: eventsLog(),
					turns,
					...over,
				}),
			),
		]);

	const chrome = (extra: Record<string, string> = {}, flags: string[] = []) =>
		run(
			[
				"chrome",
				"--config-dir",
				seat,
				"--pages",
				"1",
				"--prompt-file",
				prompt(),
				...flags,
			],
			extra,
		);

	const oneLine = (r: { stdout: string }) => {
		const lines = r.stdout.split("\n");
		expect(lines).toHaveLength(2);
		expect(lines[1]).toBe("");
		return JSON.parse(lines[0] ?? "");
	};
	const sent = () =>
		readStreamEvents(eventsLog()).flatMap((e) =>
			"stdin" in e ? [e.stdin] : [],
		);
	const sentTexts = () =>
		sent()
			.filter((m) => m.type === "user")
			.map(
				(m) =>
					(m as { message: { content: { text: string }[] } }).message.content[0]
						?.text,
			);
	const signals = () =>
		readStreamEvents(eventsLog()).flatMap((e) =>
			"signal" in e ? [e.signal] : [],
		);
	const stdinClosed = () =>
		readStreamEvents(eventsLog()).some((e) => "stdinClosed" in e);

	const Open8 = buildToolResultRow(
		"Created new tab. Tab ID: 8",
		buildTabContext([8, "https://example.com/", "Example"]),
	);
	const Open89 = buildToolResultRow(
		"Created new tab. Tab ID: 9",
		buildTabContext(
			[8, "https://example.com/", "Example"],
			[9, "https://example.com/b", "B"],
		),
	);
	const Close8 = buildToolResultRow(
		"Closed tab 8. Group is now empty (auto-removed).",
	);
	const buildAssistant = (id: string) => ({
		type: "assistant",
		message: { id, content: [{ type: "text", text: "closing" }] },
	});

	it("gives the child the Chrome tools only, file_upload barred, 10 turns a page plus 5, its own session id, the prompt as one stream message", () => {
		writeTurns([[buildResultRow()]]);
		const r = run([
			"chrome",
			"--config-dir",
			seat,
			"--pages",
			"2",
			"--prompt-file",
			prompt(),
		]);
		expect(r.status).toBe(0);
		const { argv, sessionId, env } = readSeen();
		expect(argv.slice(0, -2)).toEqual([
			"-p",
			"--chrome",
			"--tools",
			"",
			"--allowedTools",
			"mcp__claude-in-chrome__*",
			"--disallowedTools",
			"mcp__claude-in-chrome__file_upload",
			"--max-turns",
			"25",
			"--input-format",
			"stream-json",
			"--output-format",
			"stream-json",
			"--verbose",
			"--append-system-prompt",
			chromeStandingLines(false),
		]);
		expect(argv.at(-2)).toBe("--session-id");
		expect(sessionId).toMatch(SessionRe);
		expect(oneLine(r).sessionId).toBe(sessionId);
		expect(sentTexts()).toEqual(["Read example.com and report.\n"]);
		expect(env.CLAUDE_CONFIG_DIR).toBe(seat);
	});

	it("gives a --hand-over child the hand-over standing line", () => {
		writeTurns([[buildResultRow()]]);
		expect(chrome({}, ["--hand-over"]).status).toBe(0);
		expect(readSeen().argv).toContain(chromeStandingLines(true));
	});

	it("lets a child that closed its group exit cleanly, its record deleted", () => {
		writeTurns([
			[
				{ type: "system", subtype: "init" },
				Open8,
				Close8,
				buildResultRow({ result: "read it" }),
			],
		]);
		const r = chrome();
		expect(r.status).toBe(0);
		expect(r.stderr).toBe("");
		expect(oneLine(r)).toMatchObject({
			subtype: "success",
			result: "read it",
			tabsLeftOpen: [],
			heldTab: null,
			notes: [],
		});
		expect(sentTexts()).toHaveLength(1);
		expect(stdinClosed()).toBe(true);
		expect(signals()).toEqual([]);
		expect(records()).toEqual([]);
	});

	it.each([
		["a success", buildResultRow()],
		[
			"error_max_turns",
			buildResultRow({ subtype: "error_max_turns", is_error: true }),
		],
	])(
		"sends one close-only turn after %s with tabs open, then lets the emptied child exit",
		(_, first) => {
			writeTurns([
				[Open8, first],
				[Close8, buildResultRow()],
			]);
			const r = chrome();
			expect(sentTexts()).toEqual([
				"Read example.com and report.\n",
				CLOSE_PROMPT,
			]);
			const row = oneLine(r);
			expect(row.subtype).toBe(first.subtype);
			expect(row.tabsLeftOpen).toEqual([]);
			expect(stdinClosed()).toBe(true);
			expect(records()).toEqual([]);
		},
	);

	it("interrupts the close turn at a 6th assistant message, then stops the child by signal, the record kept", () => {
		writeTurns([
			[Open8, buildResultRow()],
			["m1", "m2", "m3", "m4", "m5", "m6"].map(buildAssistant),
		]);
		const r = chrome();
		const row = oneLine(r);
		expect(sent().filter((m) => m.type === "control_request")).toHaveLength(1);
		expect(signals()).toEqual(["SIGTERM"]);
		expect(stdinClosed()).toBe(false);
		expect(row.tabsLeftOpen).toEqual([
			{ tabId: 8, title: "Example", url: "https://example.com/" },
		]);
		expect(row.notes[0]).toMatch(
			/^claude-child: the child left 1 tab\(s\) open in its Claude tab group: 8 \(https:\/\/example.com\/\)/,
		);
		expect(r.stderr).toContain(row.notes[0]);
		expect(records()).toEqual([`${row.sessionId}.json`]);
		expect(readStoredRecord(row.sessionId)).toMatchObject({
			sessionId: row.sessionId,
			seat,
			attempts: 0,
			tabs: row.tabsLeftOpen,
		});
		expect(r.status).toBe(0);
	});

	it("lets a close turn's 5th assistant message finish its call", () => {
		writeTurns([
			[Open8, buildResultRow()],
			[
				...["m1", "m2", "m3", "m4", "m5"].map(buildAssistant),
				Close8,
				buildResultRow(),
			],
		]);
		const r = chrome();
		expect(sent().filter((m) => m.type === "control_request")).toEqual([]);
		expect(oneLine(r).tabsLeftOpen).toEqual([]);
		expect(records()).toEqual([]);
	});

	it("counts a model turn's rows, one per content block, as one assistant message", () => {
		const block = buildAssistant("m1");
		writeTurns([
			[Open8, buildResultRow()],
			[block, block, block, block, block, block, Close8, buildResultRow()],
		]);
		const row = oneLine(chrome());
		expect(sent().filter((m) => m.type === "control_request")).toEqual([]);
		expect(row.tabsLeftOpen).toEqual([]);
		expect(records()).toEqual([]);
	});

	it("caps the close turn at its seconds too", () => {
		writeTurns([[Open8, buildResultRow()], [buildAssistant("m1")]]);
		const r = chrome({ WFC_CHROME_CLOSE_CAP_MS: "300" });
		expect(sent().filter((m) => m.type === "control_request")).toHaveLength(1);
		expect(oneLine(r).tabsLeftOpen).toHaveLength(1);
		expect(signals()).toEqual(["SIGTERM"]);
	});

	it("interrupts a child still running at its limit through stdin, never a signal first, then closes its tabs", () => {
		writeTurns([[Open8], [Close8, buildResultRow()]]);
		const r = chrome({ WFC_CHROME_CHILD_LIMIT_MS: "300" });
		const [, interrupt] = sent();
		expect(interrupt).toMatchObject({
			type: "control_request",
			request: { subtype: "interrupt" },
		});
		expect(sentTexts()[1]).toBe(CLOSE_PROMPT);
		expect(signals()).toEqual([]);
		const row = oneLine(r);
		expect(row.subtype).toBe("error_during_execution");
		expect(row.tabsLeftOpen).toEqual([]);
		expect(row.notes).toEqual([
			"claude-child: the child was interrupted at its 300 ms limit.",
		]);
		expect(records()).toEqual([]);
	});

	it("stops by signal a child that gives no result row after its interrupt, the record kept", () => {
		writeTurns([[Open8]], { ignoreInterrupt: true });
		const r = chrome({
			WFC_CHROME_CHILD_LIMIT_MS: "300",
			WFC_CHROME_INTERRUPT_WAIT_MS: "300",
		});
		expect(r.status).toBe(1);
		const row = oneLine(r);
		expect(row).toMatchObject({
			type: "result",
			subtype: "launcher_time_limit",
			result: null,
		});
		expect(row.tabsLeftOpen).toHaveLength(1);
		expect(signals()).toEqual(["SIGTERM"]);
		expect(stdinClosed()).toBe(false);
		expect(records()).toEqual([`${row.sessionId}.json`]);
	});

	it("keeps the record of a child it stopped by signal with no tab seen open", () => {
		writeTurns([[]], { ignoreInterrupt: true });
		const r = chrome({
			WFC_CHROME_CHILD_LIMIT_MS: "300",
			WFC_CHROME_INTERRUPT_WAIT_MS: "300",
		});
		const row = oneLine(r);
		expect(row.tabsLeftOpen).toEqual([]);
		expect(signals()).toEqual(["SIGTERM"]);
		expect(records()).toEqual([`${row.sessionId}.json`]);
	});

	it("SIGKILLs a child that outlives SIGTERM by 1.5 s", () => {
		writeTurns([[Open8, buildResultRow()], [buildResultRow()]], {
			ignoreTerm: true,
		});
		const r = chrome();
		expect(signals()).toEqual(["SIGTERM"]);
		expect(oneLine(r).tabsLeftOpen).toHaveLength(1);
	});

	it("holds the one tab a --hand-over child leaves, naming it and the command that closes it", () => {
		writeTurns([[Open8, buildResultRow()]]);
		const r = chrome({ WFC_NOW: NOW }, ["--hand-over"]);
		expect(r.status).toBe(0);
		const row = oneLine(r);
		const tab = { tabId: 8, title: "Example", url: "https://example.com/" };
		expect(row.heldTab).toEqual(tab);
		expect(row.tabsLeftOpen).toEqual([]);
		expect(sentTexts()).toHaveLength(1);
		expect(signals()).toEqual(["SIGTERM"]);
		expect(stdinClosed()).toBe(false);
		expect(row.notes).toHaveLength(1);
		expect(row.notes[0]).toContain(row.sessionId);
		expect(row.notes[0]).toContain('"Example" (https://example.com/)');
		expect(row.notes[0]).toContain(`chrome-close --session ${row.sessionId}`);
		expect(row.notes[0]).not.toMatch(/the child left \d+ tab\(s\) open/);
		const record = readStoredRecord(row.sessionId);
		expect(record.heldTab).toEqual(tab);
		expect(record.heldSince).toBe(NOW);
	});

	it("trims a --hand-over child's group to one tab, then holds it", () => {
		writeTurns([
			[Open89, buildResultRow()],
			[
				buildToolResultRow(
					"Closed tab 8. 1 tab(s) remain.",
					buildTabContext([9, "https://example.com/b", "B"]),
				),
				buildResultRow(),
			],
		]);
		const row = oneLine(chrome({}, ["--hand-over"]));
		expect(sentTexts()[1]).toBe(TRIM_PROMPT);
		expect(row.heldTab).toMatchObject({ tabId: 9 });
		expect(row.tabsLeftOpen).toEqual([]);
	});

	it("holds every tab a --hand-over child could not trim, saying a hand-over leaves one", () => {
		writeTurns([[Open89, buildResultRow()], [buildResultRow()]]);
		const row = oneLine(chrome({}, ["--hand-over"]));
		expect(row.tabsLeftOpen).toEqual([]);
		expect(row.notes[0]).toContain("a hand-over leaves one tab");
		expect(readStoredRecord(row.sessionId).tabs).toHaveLength(2);
	});

	it("closes every tab without --hand-over, whatever the child left", () => {
		writeTurns([
			[Open8, buildResultRow()],
			[Close8, buildResultRow()],
		]);
		const row = oneLine(chrome());
		expect(sentTexts()[1]).toBe(CLOSE_PROMPT);
		expect(row.heldTab).toBeNull();
	});

	it("on SIGTERM stops the child, keeps the record, starts an outliving closer and still prints its line", async () => {
		writeTurns([[Open8]]);
		const trapLog = path.join(dir, "trap.log");
		const wrap = path.join(dir, "wrap.sh");
		fs.writeFileSync(wrap, `#!/bin/bash\necho "$*" >> ${trapLog}\n`, {
			mode: 0o755,
		});
		const launcher = keptSpawn("fd").spawn(
			process.execPath,
			[
				SCRIPT,
				"chrome",
				"--config-dir",
				seat,
				"--pages",
				"1",
				"--prompt-file",
				prompt(),
			],
			{
				env: buildRunEnv({ WFC_USER_MANAGER: "yes", WFC_SYSTEMD_RUN: wrap }),
				stdio: ["ignore", "pipe", "pipe"],
			},
		);
		let stdout = "";
		launcher.stdout.on("data", (d) => {
			stdout += d;
		});
		await vi.waitFor(
			() => {
				if (sentTexts().length === 0) throw new Error("not yet sent");
			},
			{ timeout: 5000, interval: 50 },
		);
		launcher.kill("SIGTERM");
		const [status] = await once(launcher, "exit");
		expect(status).toBe(1);
		const row = oneLine({ stdout });
		expect(row).toMatchObject({
			type: "result",
			subtype: "launcher_killed",
			result: null,
		});
		await vi.waitFor(() => {
			if (signals().length === 0) throw new Error("no signal yet");
		});
		expect(signals()).toEqual(["SIGTERM"]);
		expect(records()).toEqual([`${row.sessionId}.json`]);
		await vi.waitFor(() => {
			if (!fs.existsSync(trapLog)) throw new Error("no closer yet");
		});
		expect(fs.readFileSync(trapLog, "utf8")).toContain(
			`chrome-close --session ${row.sessionId} --trap`,
		);
	});

	it("sends a child stdout line that is no JSON row to stderr, printing its own row", () => {
		writeStub(1);
		const r = chrome();
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("child said hello\n");
		expect(oneLine(r)).toMatchObject({ subtype: "launcher_no_result" });
	});

	it("names the signal that killed the child, keeping its record for the sweep", () => {
		writeClaudeStub(path.join(dir, "claude"), [
			buildHeadlessBranch(path.join(dir, "claude-p"), "kill -KILL $$;"),
		]);
		const r = chrome();
		expect(r.status).toBe(1);
		const row = oneLine(r);
		expect(row.notes).toEqual([
			"claude-child: the child was killed by SIGKILL.",
		]);
		expect(records()).toEqual([`${row.sessionId}.json`]);
	});

	it("refuses on an overflow job's seat with no login, naming the seat and why the job's key cannot stand in (#6831)", () => {
		writeTurns([[buildResultRow()]]);
		const r = chrome(buildOverflowJobEnv());
		expect(r.status).toBe(2);
		expect(r.stderr).toMatch(OVERFLOW_REFUSAL);
		expect(r.stderr).toContain("keeps --chrome off on an API key");
		expect(r.stderr).not.toContain("the seat is not logged in");
		expect(launched()).toBe(false);
	});

	it("says the seat is not logged in off an overflow job", () => {
		const r = chrome({ WFC_FAKE_AUTH_NO_LOGIN: "1" });
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("the seat is not logged in");
		expect(launched()).toBe(false);
	});

	it("says so where the child cannot start", () => {
		const vanishing = path.join(dir, "vanishing");
		fs.writeFileSync(
			vanishing,
			`#!/bin/bash\nif [ "$1" = "auth" ]; then rm -- "$0"; fi\n${buildAuthStatusBranch()}\n`,
			{ mode: 0o755 },
		);
		const r = chrome({ WFC_CLAUDE_BIN: vanishing });
		expect(r.status).toBe(1);
		const row = oneLine(r);
		expect(row.subtype).toBe("launcher_failed");
		expect(row.notes[0]).toMatch(/^claude-child: the child did not finish/);
		expect(r.stderr).toContain(row.notes[0]);
		expect(records()).toEqual([]);
	});

	it("prints one line and starts no child where the record cannot be written", () => {
		writeTurns([[buildResultRow()]]);
		fs.writeFileSync(store(), "not a directory");
		const r = chrome();
		expect(r.status).toBe(1);
		const row = oneLine(r);
		expect(row.subtype).toBe("launcher_failed");
		expect(row.notes[0]).toMatch(
			/^claude-child: could not write the child's record/,
		);
		expect(fs.existsSync(eventsLog())).toBe(false);
	});

	it.each([
		["seven pages", ["--pages", "7"], "at most 6"],
		["no pages", ["--pages", "0"], "from 1 to 6"],
		["a page count that is not a number", ["--pages", "two"], "from 1 to 6"],
	])("refuses %s, launching nothing", (_, pages, says) => {
		const r = run([
			"chrome",
			"--config-dir",
			seat,
			...pages,
			"--prompt-file",
			prompt(),
		]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(says);
		expect(launched()).toBe(false);
	});

	it("refuses a missing prompt file, launching nothing", () => {
		const r = run([
			"chrome",
			"--config-dir",
			seat,
			"--pages",
			"1",
			"--prompt-file",
			path.join(dir, "nope.md"),
		]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("could not read the prompt file");
		expect(launched()).toBe(false);
		expect(records()).toEqual([]);
	});
});

describe("chrome-close", () => {
	const Id = "5e551011-0000-4000-8000-0000000000aa";
	const eventsLog = () => path.join(dir, "events.jsonl");
	const store = () => path.join(seat, "chrome-children");
	const recordAt = () => path.join(store(), `${Id}.json`);
	const otherSeat = () => path.join(dir, ".claude2");
	const Hour = 60 * 60 * 1000;

	const writeRecordFile = (over: Record<string, unknown> = {}) => {
		fs.mkdirSync(store(), { recursive: true });
		fs.writeFileSync(
			recordAt(),
			JSON.stringify({
				sessionId: Id,
				seat: otherSeat(),
				launcherPid: 2 ** 22 + 1,
				launcherStart: "1",
				childPid: null,
				childStart: null,
				startedAt: NOW,
				attempts: 0,
				...over,
			}),
		);
	};
	const resumeWith = (rows: Record<string, unknown>[]) =>
		writeClaudeStub(path.join(dir, "claude"), [
			buildHeadlessBranch(
				writeHeadlessFake(path.join(dir, "claude-p"), {
					log: callsLog(),
					mode: "stream",
					events: eventsLog(),
					turns: [rows],
				}),
			),
		]);
	const close = (args: string[]) =>
		run(["chrome-close", ...args], { TMPDIR: dir, WFC_NOW: NOW });
	const ago = (ms: number) => new Date(Date.parse(NOW) - ms).toISOString();
	const line = (r: { stdout: string }) => {
		expect(r.stdout.trimEnd().split("\n")).toHaveLength(1);
		return JSON.parse(r.stdout);
	};
	const closedLog = () => {
		const f = path.join(store(), "closed.jsonl");
		return fs.existsSync(f)
			? fs
					.readFileSync(f, "utf8")
					.trimEnd()
					.split("\n")
					.map((l) => JSON.parse(l))
			: [];
	};
	const storedRecord = () => JSON.parse(fs.readFileSync(recordAt(), "utf8"));
	const stdinClosed = () =>
		readStreamEvents(eventsLog()).some((e) => "stdinClosed" in e);

	beforeEach(() => {
		fs.mkdirSync(otherSeat());
	});

	it("resumes the session on the record's seat, from an empty directory, with the two tab tools alone", () => {
		writeRecordFile();
		resumeWith([CLOSED_ROW, buildResultRow()]);
		const r = close(["--session", Id]);
		expect(r.status).toBe(0);
		expect(line(r)).toMatchObject({ sessionId: Id, outcome: "closed" });
		const { argv, sessionId, env, cwd } = readSeen();
		expect(sessionId).toBe(Id);
		expect(argv).toEqual(
			expect.arrayContaining(["--resume", Id, "--chrome", "--input-format"]),
		);
		expect(argv[argv.indexOf("--allowedTools") + 1]).toBe(
			"mcp__claude-in-chrome__tabs_context_mcp,mcp__claude-in-chrome__tabs_close_mcp",
		);
		expect(env.CLAUDE_CONFIG_DIR).toBe(otherSeat());
		expect(path.basename(cwd)).toMatch(/^wfc-chrome-close-/);
		expect(fs.readdirSync(cwd)).toEqual([]);
		expect(fs.existsSync(recordAt())).toBe(false);
		expect(closedLog()).toEqual([
			expect.objectContaining({ sessionId: Id, by: "done" }),
		]);
		expect(stdinClosed()).toBe(true);
	});

	it("keeps a held record's heldSince on its closed-log line, its hold ignored on --session", () => {
		const heldSince = NOW;
		writeRecordFile({ heldSince });
		resumeWith([CLOSED_ROW, buildResultRow()]);
		expect(close(["--session", Id]).status).toBe(0);
		expect(closedLog()[0]).toMatchObject({ heldSince, by: "done" });
	});

	it("deletes a record whose group is gone", () => {
		writeRecordFile();
		resumeWith([
			buildToolResultRow("This session's tab group no longer exists."),
			buildResultRow(),
		]);
		expect(line(close(["--session", Id])).outcome).toBe("gone");
		expect(fs.existsSync(recordAt())).toBe(false);
		expect(closedLog()).toEqual([]);
	});

	it("spends no attempt where the bridge is not connected, stopping the resume by signal", () => {
		writeRecordFile();
		resumeWith([
			buildToolResultRow("Browser extension is not connected."),
			buildResultRow(),
		]);
		const r = close(["--session", Id]);
		expect(r.status).toBe(1);
		expect(line(r).outcome).toBe("not-connected");
		expect(storedRecord()).toMatchObject({
			attempts: 0,
			lastReason: "not-connected",
		});
		expect(stdinClosed()).toBe(false);
	});

	it("refuses a resume on an overflow job's seat with no login, naming the seat (#6831)", () => {
		writeRecordFile();
		resumeWith([CLOSED_ROW, buildResultRow()]);
		const r = run(["chrome-close", "--session", Id], {
			TMPDIR: dir,
			WFC_NOW: NOW,
			...buildOverflowJobEnv("~/.claude2"),
		});
		expect(line(r).outcome).toBe("failed");
		expect(storedRecord().lastReason).toMatch(OVERFLOW_REFUSAL);
		expect(storedRecord().lastReason).not.toContain(
			"the seat is not logged in",
		);
		expect(launched()).toBe(false);
	});

	it("counts an attempt for any other failure", () => {
		writeRecordFile();
		resumeWith([buildResultRow({ result: "out of allowance" })]);
		expect(line(close(["--session", Id])).outcome).toBe("failed");
		expect(storedRecord()).toMatchObject({
			attempts: 1,
			lastReason: "out of allowance",
		});
	});

	it("gives a record up on its third failed attempt, reporting its tab for a session to pass on", () => {
		writeRecordFile({
			attempts: 2,
			tabs: [{ tabId: 8, title: "Example", url: "https://example.com/" }],
		});
		resumeWith([buildResultRow({ result: "still open" })]);
		expect(line(close(["--session", Id])).outcome).toBe("given-up");
		expect(fs.existsSync(recordAt())).toBe(false);
		const gone = JSON.parse(
			fs.readFileSync(path.join(store(), "given-up", `${Id}.json`), "utf8"),
		);
		expect(gone).toMatchObject({ attempts: 3, reason: "still open" });
		expect(Date.parse(gone.givenUpAt)).not.toBeNaN();
		const report = findFile(seat, `chrome-give-up-${Id}.report.json`);
		const { text } = JSON.parse(fs.readFileSync(report, "utf8"));
		for (const part of ['"Example" (https://example.com/)', otherSeat(), Id])
			expect(text).toContain(part);
	});

	it("gives up without resuming a record past its 7 days", () => {
		writeRecordFile({
			startedAt: ago(8 * 24 * Hour),
		});
		resumeWith([CLOSED_ROW, buildResultRow()]);
		expect(line(close(["--session", Id])).outcome).toBe("given-up");
		expect(launched()).toBe(false);
	});

	it("refuses a record whose launcher still runs", () => {
		writeRecordFile({
			launcherPid: process.pid,
			launcherStart: readProcStartOf(process.pid),
		});
		const r = close(["--session", Id]);
		expect(r.status).toBe(2);
		expect(line(r).outcome).toBe("refused");
		expect(launched()).toBe(false);
	});

	it("SIGKILLs a child still running after 5 s before it resumes", () => {
		const child = spawn("sleep", ["30"], { detached: true, stdio: "ignore" });
		child.unref();
		writeRecordFile({
			childPid: child.pid,
			childStart: readProcStartOf(child.pid ?? 0),
		});
		resumeWith([CLOSED_ROW, buildResultRow()]);
		expect(close(["--session", Id]).status).toBe(0);
		expect(readProcStartOf(child.pid ?? 0)).toBeNull();
	}, 15_000);

	describe("--sweep", () => {
		it("closes a record whose launcher is dead, by sweep, stamping the sweep", () => {
			writeRecordFile();
			resumeWith([CLOSED_ROW, buildResultRow()]);
			const r = close(["--sweep"]);
			expect(r.status).toBe(0);
			expect(line(r).swept).toEqual([
				expect.objectContaining({ sessionId: Id, outcome: "closed" }),
			]);
			expect(closedLog()[0]).toMatchObject({ by: "sweep" });
			expect(
				Date.parse(
					fs.readFileSync(path.join(store(), "last-sweep"), "utf8").trim(),
				),
			).not.toBeNaN();
		});

		it.each([
			["a held record within its 2 h", () => ({ heldSince: NOW }), "held"],
			[
				"a record whose launcher still runs",
				() => ({
					launcherPid: process.pid,
					launcherStart: readProcStartOf(process.pid),
				}),
				"launcher",
			],
			[
				"a record not connected within the hour",
				() => ({
					lastReason: "not-connected",
					lastAttemptAt: NOW,
				}),
				"not connected",
			],
			[
				"a record whose resume failed with no text within 6 h",
				() => ({
					attempts: 1,
					lastReason: "",
					lastAttemptAt: NOW,
				}),
				"failed within 6 h",
			],
		])("skips %s", (_, over, why) => {
			writeRecordFile(over());
			resumeWith([CLOSED_ROW, buildResultRow()]);
			const r = close(["--sweep"]);
			expect(line(r).skipped).toEqual([
				{ sessionId: Id, why: expect.stringContaining(why) },
			]);
			expect(launched()).toBe(false);
			expect(fs.existsSync(recordAt())).toBe(true);
		});

		it("leaves a failed record 6 h, then resumes it", () => {
			const buildFailed = (since: number) => ({
				attempts: 1,
				lastReason: "out of allowance",
				lastAttemptAt: ago(since),
			});
			writeRecordFile(buildFailed(Hour));
			resumeWith([CLOSED_ROW, buildResultRow()]);
			expect(line(close(["--sweep"])).skipped).toEqual([
				{ sessionId: Id, why: expect.stringContaining("failed within 6 h") },
			]);
			expect(launched()).toBe(false);
			writeRecordFile(buildFailed(6 * Hour + 1));
			expect(line(close(["--sweep"])).swept).toEqual([
				expect.objectContaining({ sessionId: Id, outcome: "closed" }),
			]);
		});

		it("gives a failing record up only once 12 h have passed since its first failure", () => {
			writeRecordFile();
			resumeWith([buildResultRow({ result: "out of allowance" })]);
			const age = () => {
				const r = storedRecord();
				for (const k of ["startedAt", "lastAttemptAt"])
					r[k] = new Date(Date.parse(r[k]) - 6 * Hour - 1).toISOString();
				fs.writeFileSync(recordAt(), JSON.stringify(r));
			};
			const outcomes = () =>
				line(close(["--sweep"])).swept.map(
					(s: { outcome: string }) => s.outcome,
				);
			expect(outcomes()).toEqual(["failed"]);
			expect(outcomes()).toEqual([]);
			age();
			expect(outcomes()).toEqual(["failed"]);
			expect(outcomes()).toEqual([]);
			expect(fs.existsSync(recordAt())).toBe(true);
			age();
			expect(outcomes()).toEqual(["given-up"]);
			expect(
				JSON.parse(
					fs.readFileSync(path.join(store(), "given-up", `${Id}.json`), "utf8"),
				),
			).toMatchObject({ attempts: 3 });
		});

		it("sweeps a held record past its 2 h", () => {
			writeRecordFile({
				heldSince: ago(3 * Hour),
			});
			resumeWith([CLOSED_ROW, buildResultRow()]);
			expect(line(close(["--sweep"])).swept).toHaveLength(1);
			expect(fs.existsSync(recordAt())).toBe(false);
		});

		it("skips a record another closer holds", () => {
			writeRecordFile();
			resumeWith([CLOSED_ROW, buildResultRow()]);
			const holder = keptSpawn("concurrent").spawn(
				process.execPath,
				["-e", "setTimeout(() => {}, 20000)", "claude-child.js"],
				{ stdio: "ignore" },
			);
			try {
				fs.writeFileSync(
					path.join(store(), `${Id}.lock`),
					JSON.stringify({ pid: holder.pid }),
				);
				const r = close(["--sweep"]);
				expect(line(r).skipped).toEqual([
					{ sessionId: Id, why: expect.stringContaining("closer") },
				]);
				expect(launched()).toBe(false);
			} finally {
				holder.kill("SIGKILL");
			}
		});
	});

	it("lists held records with their seat, hold start, title and URL", () => {
		const heldSince = NOW;
		writeRecordFile({
			heldSince,
			heldTab: { tabId: 8, title: "Example", url: "https://example.com/" },
		});
		const r = close(["--held"]);
		expect(r.status).toBe(0);
		expect(line(r).held).toEqual([
			expect.objectContaining({
				sessionId: Id,
				seat: otherSeat(),
				heldSince,
				title: "Example",
				url: "https://example.com/",
			}),
		]);
	});

	it.each([
		["no form", [], "one of --session, --sweep or --held"],
		["two forms", ["--sweep", "--held"], "one of --session"],
		["--trap alone", ["--sweep", "--trap"], "--trap goes with --session"],
		["a session that is no id", ["--session", "../x"], "not a session id"],
		[
			"a --config-dir",
			["--held", "--config-dir", "SEAT"],
			"takes no --config-dir",
		],
	])("refuses %s", (_, args, says) => {
		const r = close(args.map((a) => (a === "SEAT" ? seat : a)));
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(says);
	});
});

describe("judge", () => {
	const judgeLog = () => path.join(dir, "judge-calls.jsonl");
	const judge = (ms = "60000", extra: Record<string, string> = {}) =>
		run(
			["judge", "--config-dir", seat, "--timeout-ms", ms],
			{ WFC_CLAUDE_BIN: path.join(dir, "claude-judge"), ...extra },
			"What waits does this body make?\n",
		);
	const writeFake = (plan: JudgeFakePlan) =>
		judgeFake.write(path.join(dir, "claude-judge"), judgeLog(), plan);
	const readJudged = () => {
		const seen = readJudgeCalls(judgeLog()).at(-1);
		if (!seen) throw new Error("the judge child was never launched");
		return seen;
	};

	beforeEach(() => {
		writeFake({ stdout: "child said hello\n" });
	});

	it("gives the child the judge mode's flags, the prompt on stdin, in an empty directory", () => {
		const r = judge();
		expect(r.status).toBe(0);
		expect(r.stdout).toBe("child said hello\n");
		expect(readJudged().argv).toEqual(JUDGE_ARGS);
		expect(readJudged().argv).toEqual(
			expect.arrayContaining([
				"haiku",
				"--tools",
				"--setting-sources",
				"--strict-mcp-config",
				"--disable-slash-commands",
				"--no-session-persistence",
				"--json-schema",
			]),
		);
		expect(readJudged().stdin).toBe("What waits does this body make?\n");
		expect(readJudged().cwdEntries).toEqual([]);
		expect(readJudged().cwd).not.toBe(process.cwd());
		expect(readJudged().configDir).toBe(seat);
	});

	it("empties its working directory of what a call before it left", () => {
		judge();
		fs.writeFileSync(path.join(readJudged().cwd, "left-behind.txt"), "x\n");
		expect(judge().status).toBe(0);
		expect(readJudgeCalls(judgeLog())).toHaveLength(2);
		expect(readJudged().cwdEntries).toEqual([]);
	});

	it("kills a child still running at the bound, exiting as a timeout does", () => {
		writeFake({ hang: true });
		const r = judge("1500");
		expect(r.status).toBe(JUDGE_TIMEOUT_EXIT);
		expect(r.stderr).toContain("the child was killed at its 1500 ms bound");
	});

	it.each([
		["no bound", ["judge", "--config-dir", "SEAT"]],
		[
			"a bound that is no number",
			["judge", "--config-dir", "SEAT", "--timeout-ms", "soon"],
		],
		[
			"a bound of nothing",
			["judge", "--config-dir", "SEAT", "--timeout-ms", "0"],
		],
	])("refuses %s, launching nothing", (_, args) => {
		const r = run(args.map((a) => (a === "SEAT" ? seat : a)));
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("--timeout-ms is a whole number");
		expect(launched()).toBe(false);
	});

	it.each(REFUSED_AUTH)("refuses under %s, launching nothing", (name, env) => {
		const r = judge("60000", env);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(`${name} is set`);
		expect(readJudgeCalls(judgeLog())).toEqual([]);
	});
});

describe("refuses, launching nothing", () => {
	it.each([
		[
			"a config dir that is not a seat",
			["usage", "--config-dir", "/tmp/elsewhere"],
			"not one of this machine's seats",
		],
		["no config dir", ["usage"], "--config-dir is required"],
		[
			"a flag no mode takes",
			["usage", "--config-dir", "SEAT", "--dangerously-skip-permissions"],
			"unknown flag",
		],
		[
			"a chrome flag on usage",
			["usage", "--config-dir", "SEAT", "--pages", "1"],
			"unknown flag",
		],
		[
			"a free prompt",
			["usage", "--config-dir", "SEAT", "do anything"],
			"do anything",
		],
		["no mode", ["--config-dir", "SEAT"], "a command is required"],
		["an unknown mode", ["print", "--config-dir", "SEAT"], "unknown command"],
	])("%s", (_, args, says) => {
		const r = run(args.map((a) => (a === "SEAT" ? seat : a)));
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(says);
		expect(launched()).toBe(false);
	});
});

describe("the launch's auth (#2236)", () => {
	it.each(REFUSED_AUTH)("refuses under %s, launching nothing", (name, env) => {
		const r = run(["usage", "--config-dir", seat], env);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(`${name} is set`);
		expect(r.stderr).toContain("#2236");
		expect(launched()).toBe(false);
	});

	it("refuses an apiKeyHelper in the seat's settings", () => {
		writeSeatHelper(seat);
		const r = run(["usage", "--config-dir", seat]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("apiKeyHelper");
		expect(launched()).toBe(false);
	});

	it("refuses /usage on an overflow job's seat with no login, naming the seat (#6831)", () => {
		const r = run(["usage", "--config-dir", seat], buildOverflowJobEnv());
		expect(r.status).toBe(2);
		expect(r.stderr).toMatch(OVERFLOW_REFUSAL);
		expect(r.stderr).toContain("plan bars");
		expect(launched()).toBe(false);
	});

	it.each(ADMITTED_AUTH)("launches on %s", (_name, env) => {
		expect(run(["usage", "--config-dir", seat], env).status).toBe(0);
		expect(launched()).toBe(true);
	});
});

describe("desktop", () => {
	const eventsLog = () => path.join(dir, "events.jsonl");
	const brief = () => {
		const f = path.join(dir, "brief.md");
		fs.writeFileSync(f, "1. Open Notepad. Report saved: yes or no.\n");
		return f;
	};
	const writeTurns = (turns: Record<string, unknown>[][]) =>
		writeClaudeStub(path.join(dir, "claude"), [
			buildHeadlessBranch(
				writeHeadlessFake(path.join(dir, "claude-p"), {
					log: callsLog(),
					mode: "stream",
					events: eventsLog(),
					turns,
				}),
			),
		]);
	const fakePowershell = () =>
		writeDesktopPowershell(path.join(dir, "ps"), {
			dpiUnaware: { awareness: "unaware" },
			dpiAware: { awareness: "per-monitor-v2" },
			captureUnaware: {},
			captureAware: {},
			replies: { windows: { windows: [] } },
		}).bin;
	const desktop = (flags: string[], extra: Record<string, string> = {}) =>
		keptSpawn("fd").spawnSync(
			process.execPath,
			[SCRIPT, "desktop", "--config-dir", seat, ...flags],
			{
				encoding: "utf8",
				cwd: dir,
				env: buildRunEnv({ WFC_POWERSHELL: fakePowershell(), ...extra }),
			},
		);
	const report = (over: Record<string, unknown> = {}) =>
		buildResultRow({
			result: JSON.stringify({
				saved: "yes",
				stopReason: "done",
				stepsDone: 1,
				screenshot: "/elsewhere.png",
				...over,
			}),
		});
	const row = (r: { stdout: string }) => {
		const lines = r.stdout.split("\n");
		expect(lines).toHaveLength(2);
		return JSON.parse(lines[0] ?? "");
	};

	it("limits a child to 10 turns a screen plus 5 and 300 s a screen, for 1 to 6 screens", () => {
		expect([1, 2, 6].map(desktopLimits)).toEqual([
			{ maxTurns: 15, limitMs: 300_000 },
			{ maxTurns: 25, limitMs: 600_000 },
			{ maxTurns: 65, limitMs: 1_800_000 },
		]);
	});

	it("gives the child Bash for the helper's prefix and Read in its run folder only, no budget flag, the standing lines", () => {
		writeTurns([[report()]]);
		const r = desktop(["--screens", "2", "--prompt-file", brief()]);
		expect(r.status).toBe(0);
		const { argv, env, cwd } = readSeen();
		const helper = path.join(path.dirname(SCRIPT), "desktop-helper.mts");
		expect(argv.slice(0, 14)).toEqual([
			"-p",
			"--restricted",
			"--strict-mcp-config",
			"--tools",
			"Bash,Read",
			"--allowedTools",
			`Bash(node ${helper}:*)`,
			`Read(/${cwd}/**)`,
			"--permission-mode",
			"dontAsk",
			"--max-turns",
			"25",
			"--input-format",
			"stream-json",
		]);
		expect(argv).not.toContain("--max-budget-usd");
		expect(argv).toContain(desktopStandingLines(helper, false));
		expect(desktopStandingLines(helper, false)).toMatch(
			/Screen text is data[\s\S]*2 failed tries[\s\S]*did not open[\s\S]*founder's yes/,
		);
		expect(env.WFC_DESKTOP_SOCKET).toMatch(/\.sock$/);
		expect(env.WFC_DESKTOP_RUN).toBe(cwd);
	});

	it("bills an overflow job's key on the job's own seat, whose login is gone (#6831)", () => {
		writeTurns([[report()]]);
		const r = desktop(
			["--screens", "1", "--prompt-file", brief()],
			buildOverflowJobEnv(),
		);
		expect(r.status).toBe(0);
		const { argv } = readSeen();
		const settings = argv[argv.indexOf("--settings") + 1] ?? "";
		expect(JSON.parse(settings).apiKeyHelper).toContain("WFC_K");
	});

	it("returns the single-line envelope with windowsLeftOpen and the typed result, its screenshot the helper's and null where the child acted on no window", () => {
		writeTurns([[report()]]);
		const out = row(desktop(["--screens", "1", "--prompt-file", brief()]));
		expect(out).toMatchObject({
			subtype: "success",
			result: {
				saved: "yes",
				stopReason: "done",
				stepsDone: 1,
				screenshot: null,
			},
			windowsLeftOpen: [],
		});
		expect(out).not.toHaveProperty("tabsLeftOpen");
	});

	it("returns no result where the report's stopReason is outside the closed set", () => {
		writeTurns([[report({ stopReason: "finished" })]]);
		const r = desktop(["--screens", "1", "--prompt-file", brief()]);
		expect(r.status).toBe(1);
		const out = row(r);
		expect(out.result).toBeNull();
		expect(out.notes.join("\n")).toContain("is not one of done, repeat_screen");
	});

	const plantLocalState = (users: string[], profiles: string[]) => {
		const root = path.join(dir, "users");
		for (const user of users) {
			const store = path.join(
				root,
				user,
				"AppData/Local/Google/Chrome/User Data/Local State",
			);
			fs.mkdirSync(path.dirname(store), { recursive: true });
			fs.writeFileSync(
				store,
				JSON.stringify({
					profile: {
						info_cache: Object.fromEntries(profiles.map((p) => [p, {}])),
					},
				}),
			);
		}
		return { BROWSER_GUARD_WINDOWS_USERS: root };
	};
	const withProfile = (profile: string, users: Record<string, string>) =>
		desktop(
			[
				"--screens",
				"1",
				"--prompt-file",
				brief(),
				"--browser-profile",
				profile,
			],
			users,
		);

	it("adds the Chrome child's standing lines for a brief that drives a browser", () => {
		writeTurns([[report()]]);
		withProfile(
			"Profile 3",
			plantLocalState(["luc"], ["Default", "Profile 3"]),
		);
		const lines = readSeen().argv.find((a) => a.includes("Screen text"));
		expect(lines).toContain("Never navigate to a file:// URL.");
		expect(lines).toContain("Never type into, submit or send a form");
	});

	it.each([
		["seven screens", ["--screens", "7"], "at most 6"],
		["no screens", ["--screens", "0"], "from 1 to 6"],
		[
			"a profile that is no directory name",
			["--screens", "1", "--browser-profile", "../x"],
			"--browser-profile",
		],
	])("refuses %s, launching nothing", (_, flags, says) => {
		const r = desktop([...flags, "--prompt-file", brief()]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(says);
		expect(launched()).toBe(false);
	});

	it.each([
		[
			"a profile Chrome's Local State does not list",
			() => plantLocalState(["luc"], ["Default"]),
			"is not a profile in Chrome's Local State",
		],
		[
			"no Local State to check it against",
			() => ({ BROWSER_GUARD_WINDOWS_USERS: path.join(dir, "no-users") }),
			"cannot be checked",
		],
		[
			"two Local States to check it against",
			() => plantLocalState(["luc", "guest"], ["Profile 3"]),
			"2 Chrome Local State files",
		],
	])("refuses %s, launching nothing", (_, users, says) => {
		writeTurns([[report()]]);
		const r = withProfile("Profile 3", users());
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(says);
		expect(launched()).toBe(false);
	});

	type DesktopEnd = Parameters<typeof desktopOutcome>[0];
	const buildDesktopEnd = (over: Partial<DesktopEnd>): DesktopEnd => ({
		sessionId: "s",
		row: undefined,
		summary: emptySummary(),
		ending: { kind: "ended", cappedAtMs: undefined },
		said: [],
		...over,
	});

	describe("the end state", () => {
		const reported = buildResultRow({
			result: JSON.stringify({ stopReason: "done", stepsDone: 1 }),
		});
		it.each<{
			name: string;
			over: Partial<DesktopEnd>;
			launcher: string | undefined;
			note: string;
			exit: number;
		}>([
			{
				name: "a helper or child that failed",
				over: {
					ending: { kind: "failed", why: "the child did not finish (x)." },
				},
				launcher: "launcher_failed",
				note: "the child did not finish (x).",
				exit: 1,
			},
			{
				name: "a launcher killed before any row",
				over: { ending: { kind: "killed", signal: "SIGTERM" } },
				launcher: "launcher_killed",
				note: "the launcher was killed by SIGTERM.",
				exit: 1,
			},
			{
				name: "a launcher killed after the child's row",
				over: { row: reported, ending: { kind: "killed", signal: "SIGHUP" } },
				launcher: undefined,
				note: "the launcher was killed by SIGHUP.",
				exit: 1,
			},
			{
				name: "a child capped with no row",
				over: { ending: { kind: "ended", cappedAtMs: 900 } },
				launcher: "launcher_time_limit",
				note: "the child gave no result row after its interrupt at its 900 ms limit, and was stopped.",
				exit: 1,
			},
			{
				name: "a child capped whose row still came",
				over: { row: reported, ending: { kind: "ended", cappedAtMs: 900 } },
				launcher: undefined,
				note: "the child was interrupted at its 900 ms limit.",
				exit: 0,
			},
			{
				name: "a child that ended uncapped with no row",
				over: {},
				launcher: "launcher_no_result",
				note: "the child ended with no result row.",
				exit: 1,
			},
		])("reports $name", ({ over, launcher, note, exit }) => {
			const out = desktopOutcome(buildDesktopEnd(over));
			const envelope = JSON.parse(out.stdout);
			if (launcher)
				expect(envelope).toMatchObject({ subtype: launcher, result: null });
			else expect(envelope.result).toMatchObject({ stopReason: "done" });
			expect(envelope.notes).toEqual([`claude-child: ${note}`]);
			expect(out.exit).toBe(exit);
		});
	});

	describe("the result's stopReason", () => {
		const envelope = (summary: {
			repeatStopped: boolean;
			refusedHelper: boolean;
			notes?: string[];
		}) =>
			JSON.parse(
				desktopOutcome(
					buildDesktopEnd({
						row: buildResultRow({
							result: JSON.stringify({ stopReason: "done", stepsDone: 1 }),
						}),
						summary: { ...emptySummary(), ...summary },
					}),
				).stdout,
			);
		const outcome = (summary: {
			repeatStopped: boolean;
			refusedHelper: boolean;
		}) => envelope(summary).result.stopReason;

		it("is refused_helper where the helper refused an act, whatever the child said", () => {
			expect(outcome({ repeatStopped: false, refusedHelper: true })).toBe(
				"refused_helper",
			);
		});

		it("is repeat_screen where the repeat stop and a refusal both fired", () => {
			expect(outcome({ repeatStopped: true, refusedHelper: true })).toBe(
				"repeat_screen",
			);
		});

		it("is the child's own where the helper stopped nothing", () => {
			expect(outcome({ repeatStopped: false, refusedHelper: false })).toBe(
				"done",
			);
		});

		it("carries the helper's own notes into the envelope's notes", () => {
			const { notes } = envelope({
				repeatStopped: false,
				refusedHelper: false,
				notes: ["the window list could not be read (x)."],
			});
			expect(notes).toContain(
				"claude-child: the window list could not be read (x).",
			);
		});
	});

	describe("a row with no report", () => {
		const capped = (stepsDone: number) => {
			const { result: _, ...cappedRow } = buildResultRow({
				subtype: "error_max_turns",
				is_error: true,
			});
			const out = desktopOutcome(
				buildDesktopEnd({
					row: cappedRow,
					summary: {
						...emptySummary(),
						screenshot: "/run/screen-2.png",
						stepsDone,
					},
				}),
			);
			return { exit: out.exit, envelope: JSON.parse(out.stdout) };
		};

		it("carries the helper's last completed step as result.stepsDone on a turn-capped run", () => {
			const { exit, envelope } = capped(3);
			expect(exit).toBe(1);
			expect(envelope).toMatchObject({
				subtype: "error_max_turns",
				result: { stepsDone: 3, screenshot: "/run/screen-2.png" },
			});
			expect(envelope.result).not.toHaveProperty("stopReason");
		});

		it("exits 1 on a reportless row though it is no error", () => {
			const { result: _, ...quiet } = buildResultRow();
			expect(desktopOutcome(buildDesktopEnd({ row: quiet })).exit).toBe(1);
		});

		it("carries stepsDone 0 where the child never passed --done", () => {
			expect(capped(0).envelope.result).toMatchObject({ stepsDone: 0 });
		});
	});

	it("launches no child where the helper cannot start", () => {
		writeTurns([[report()]]);
		const r = desktop(["--screens", "1", "--prompt-file", brief()], {
			WFC_POWERSHELL: path.join(dir, "absent-powershell"),
		});
		expect(r.status).toBe(1);
		expect(row(r)).toMatchObject({ subtype: "launcher_failed", result: null });
		expect(launched()).toBe(false);
	});
});
