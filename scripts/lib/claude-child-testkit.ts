import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect } from "vitest";
import { buildTabContext, buildToolResultRow } from "./chrome-rows-fake.ts";
import { writeClaudeStub } from "./claude-stub.ts";
import {
	buildHeadlessBranch,
	readHeadlessCalls,
	readStreamEvents,
	writeHeadlessFake,
} from "./headless-run-fake.ts";
import { keptSpawn } from "./kept-spawn.js";

export const SCRIPT = path.resolve(__dirname, "..", "claude-child.js");

export let dir = "";
export let seat = "";

export const callsLog = () => path.join(dir, "calls.jsonl");

export const writeStub = (exit = 0) =>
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

export const childDirFixture = () => {
	beforeEach(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), "claude-child-"));
		seat = path.join(dir, ".claude");
		fs.mkdirSync(seat);
		writeStub();
	});

	afterEach(() => {
		fs.rmSync(dir, { recursive: true, force: true });
	});
};

export const buildRunEnv = (extra: Record<string, string>) => ({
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

export const run = (
	args: string[],
	extra: Record<string, string> = {},
	input?: string,
) =>
	keptSpawn("fd").spawnSync(process.execPath, [SCRIPT, ...args], {
		encoding: "utf8",
		input,
		env: buildRunEnv(extra),
	});

export const buildOverflowJobEnv = (jobSeat = "~/.claude") => {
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

export const OVERFLOW_REFUSAL =
	/is this overflow job's seat \(key=WFC_K\), and `claude auth status` there reads authMethod "none"/;

export const NOW = "2026-11-17T12:00:00.000Z";

export const CLOSED_ROW = buildToolResultRow(
	"Closed tab 8. Group is now empty (auto-removed).",
);

export const findFile = (root: string, name: string): string => {
	const hit = (fs.readdirSync(root, { recursive: true }) as string[]).find(
		(f) => path.basename(f) === name,
	);
	if (!hit) throw new Error(`no ${name} under ${root}`);
	return path.join(root, hit);
};

export const readSeen = () => {
	const [seen] = readHeadlessCalls(callsLog());
	if (!seen) throw new Error("the child was never launched");
	return seen;
};
export const launched = () => readHeadlessCalls(callsLog()).length > 0;

export const SessionRe =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const eventsLog = () => path.join(dir, "events.jsonl");
export const store = () => path.join(seat, "chrome-children");
export const records = () =>
	fs.existsSync(store())
		? fs.readdirSync(store()).filter((n) => n.endsWith(".json"))
		: [];
export const readStoredRecord = (id: string) =>
	JSON.parse(fs.readFileSync(path.join(store(), `${id}.json`), "utf8"));

export const prompt = () => {
	const f = path.join(dir, "prompt.md");
	fs.writeFileSync(f, "Read example.com and report.\n");
	return f;
};

export const writeTurns = (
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

export const chrome = (
	extra: Record<string, string> = {},
	flags: string[] = [],
) =>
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

export const oneLine = (r: { stdout: string }) => {
	const lines = r.stdout.split("\n");
	expect(lines).toHaveLength(2);
	expect(lines[1]).toBe("");
	return JSON.parse(lines[0] ?? "");
};
export const sent = () =>
	readStreamEvents(eventsLog()).flatMap((e) => ("stdin" in e ? [e.stdin] : []));
export const sentTexts = () =>
	sent()
		.filter((m) => m.type === "user")
		.map(
			(m) =>
				(m as { message: { content: { text: string }[] } }).message.content[0]
					?.text,
		);
export const signals = () =>
	readStreamEvents(eventsLog()).flatMap((e) =>
		"signal" in e ? [e.signal] : [],
	);
export const stdinClosed = () =>
	readStreamEvents(eventsLog()).some((e) => "stdinClosed" in e);

export const Open8 = buildToolResultRow(
	"Created new tab. Tab ID: 8",
	buildTabContext([8, "https://example.com/", "Example"]),
);
export const Open89 = buildToolResultRow(
	"Created new tab. Tab ID: 9",
	buildTabContext(
		[8, "https://example.com/", "Example"],
		[9, "https://example.com/b", "B"],
	),
);
export const buildAssistant = (id: string) => ({
	type: "assistant",
	message: { id, content: [{ type: "text", text: "closing" }] },
});

export const CLOSE_ID = "5e551011-0000-4000-8000-0000000000aa";
export const recordAt = () => path.join(store(), `${CLOSE_ID}.json`);
export const otherSeat = () => path.join(dir, ".claude2");
export const Hour = 60 * 60 * 1000;

export const writeRecordFile = (over: Record<string, unknown> = {}) => {
	fs.mkdirSync(store(), { recursive: true });
	fs.writeFileSync(
		recordAt(),
		JSON.stringify({
			sessionId: CLOSE_ID,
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
export const resumeWith = (rows: Record<string, unknown>[]) =>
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
export const close = (args: string[]) =>
	run(["chrome-close", ...args], { TMPDIR: dir, WFC_NOW: NOW });
export const ago = (ms: number) => new Date(Date.parse(NOW) - ms).toISOString();
export const line = (r: { stdout: string }) => {
	expect(r.stdout.trimEnd().split("\n")).toHaveLength(1);
	return JSON.parse(r.stdout);
};
export const closedLog = () => {
	const f = path.join(store(), "closed.jsonl");
	return fs.existsSync(f)
		? fs
				.readFileSync(f, "utf8")
				.trimEnd()
				.split("\n")
				.map((l) => JSON.parse(l))
		: [];
};
export const storedRecord = () =>
	JSON.parse(fs.readFileSync(recordAt(), "utf8"));

export const closeStoreFixture = () => {
	beforeEach(() => {
		fs.mkdirSync(otherSeat());
	});
};
