import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect } from "vitest";
import { buildChromeAnswer, buildTabContext } from "./chrome-rows-fake.ts";
import {
	buildFakeDesktop,
	buildOpenGroup,
	type FakeGroup,
	type FakeWindow,
} from "./chrome-windows-fake.ts";
import { writeClaudeStub } from "./claude-stub.ts";
import { writeFakeBin } from "./fake-bin.ts";
import {
	buildHeadlessBranch,
	readHeadlessCalls,
	readStreamEvents,
	writeHeadlessFake,
} from "./headless-run-fake.ts";
import { keptSpawn } from "./kept-spawn.js";
import { shellQuote } from "./sh-quote.mts";

export const SCRIPT = path.resolve(__dirname, "..", "claude-child.js");

export let dir = "";
export let seat = "";

const callsLog = () => path.join(dir, "calls.jsonl");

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

const buildQuietDesktop = () => ({
	WFC_POWERSHELL: writeFakeBin(
		path.join(dir, "quiet-desktop"),
		"powershell",
		`echo '{"processes":2,"windows":[]}'`,
	),
	WFC_WSLPATH: writeFakeBin(
		path.join(dir, "quiet-desktop"),
		"wslpath",
		'echo "$2"',
	),
});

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
	BROWSER_GUARD_WINDOWS_USERS: path.join(dir, "Users"),
	MEMWATCH_MINUTE_LOG: path.join(dir, "memwatch-minute.jsonl"),
	...buildQuietDesktop(),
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

export const readSeen = () => {
	const [seen] = readHeadlessCalls(callsLog());
	if (!seen) throw new Error("the child was never launched");
	return seen;
};
export const hasLaunched = () => readHeadlessCalls(callsLog()).length > 0;

export const eventsLog = () => path.join(dir, "events.jsonl");
export const store = () => path.join(seat, "chrome-children");
export const turnFile = () => path.join(store(), "running.lock");
export const readRecords = () =>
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
export const readSent = () =>
	readStreamEvents(eventsLog()).flatMap((e) => ("stdin" in e ? [e.stdin] : []));
export const readSentTexts = () =>
	readSent()
		.filter((m) => m.type === "user")
		.map(
			(m) =>
				(m as { message: { content: { text: string }[] } }).message.content[0]
					?.text,
		);
export const readSignals = () =>
	readStreamEvents(eventsLog()).flatMap((e) =>
		"signal" in e ? [e.signal] : [],
	);
export const isStdinClosed = () =>
	readStreamEvents(eventsLog()).some((e) => "stdinClosed" in e);

export const OPEN_8 = buildChromeAnswer(
	"Created new tab. Tab ID: 8",
	buildTabContext([8, "https://example.com/", "Example"]),
);
export const CLOSE_ID = "5e551011-0000-4000-8000-0000000000aa";
export const OTHER_ID = "00000000-0000-4000-8000-0000000000c2";
export const ONE = ["--session", CLOSE_ID];
export const recordAt = () => path.join(store(), `${CLOSE_ID}.json`);
export const otherSeat = () => path.join(dir, ".claude2");
export const HOUR_MS = 60 * 60 * 1000;

export const signIntoProfile = (at: string) => {
	fs.writeFileSync(
		path.join(at, ".claude.json"),
		JSON.stringify({ oauthAccount: { emailAddress: "seat@example.com" } }),
	);
	const data = path.join(dir, "Users/me/AppData/Local/Google/Chrome/User Data");
	fs.mkdirSync(data, { recursive: true });
	fs.writeFileSync(
		path.join(data, "Local State"),
		JSON.stringify({
			profile: {
				info_cache: { "Profile 1": { user_name: "seat@example.com" } },
			},
		}),
	);
};
export const writeRecordFile = (over: Record<string, unknown> = {}) => {
	fs.mkdirSync(store(), { recursive: true });
	fs.writeFileSync(
		recordAt(),
		JSON.stringify({
			sessionId: CLOSE_ID,
			seat: otherSeat(),
			profile: "Profile 1",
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
export const close = (args: string[], extra: Record<string, string> = {}) =>
	run(["chrome-close", ...args], { TMPDIR: dir, WFC_NOW: NOW, ...extra });
export const ago = (ms: number) => new Date(Date.parse(NOW) - ms).toISOString();
export const line = (r: { stdout: string }) => {
	expect(r.stdout.trimEnd().split("\n")).toHaveLength(1);
	return JSON.parse(r.stdout);
};
export const readEnd = (r: { status: number | null; stdout: string }) => ({
	status: r.status,
	outcome: line(r).outcome,
});
export const readClosedLog = () => {
	const f = path.join(store(), "closed.jsonl");
	return fs.existsSync(f)
		? fs
				.readFileSync(f, "utf8")
				.trimEnd()
				.split("\n")
				.map((l) => JSON.parse(l))
		: [];
};
export const PAGE_8 = { title: "Example", url: "https://example.com/" };
export const TAB_8 = { tabId: 8, ...PAGE_8 };
export const GROUP_8 = buildOpenGroup(4, "42.8", "Example");
export const SEAT_APP = "Chrome.UserData.Profile1";
export const WINDOW_8: FakeWindow = {
	hwnd: 4,
	title: "Example - Google Chrome",
	app: SEAT_APP,
};

export const openDesktop = ({
	groups = [GROUP_8],
	windows = [WINDOW_8],
	hasBar = true,
}: {
	groups?: FakeGroup[];
	windows?: FakeWindow[];
	hasBar?: boolean;
} = {}) => {
	const desktop = buildFakeDesktop(dir);
	desktop.write(windows);
	desktop.writeGroups(groups, { hasBar });
	return { desktop, env: { WFC_POWERSHELL: desktop.writePowershell() } };
};

export const buildShutChromeEnv = (
	desktop: ReturnType<typeof buildFakeDesktop>,
) => ({
	WFC_CHROME_EXE: writeFakeBin(dir, "chrome", ""),
	WFC_CHROME_PAIR_WAIT_MS: "1",
	WFC_POWERSHELL: desktop.writePowershell({ quitsUnshown: true }),
});

export const writeClaudeCopying = (from: string, to: string) =>
	writeFakeBin(
		dir,
		"claude-copying",
		`if [ "$1" = "-p" ]; then cp ${shellQuote(from)} ${shellQuote(to)}; fi
exec ${shellQuote(path.join(dir, "claude"))} "$@"`,
	);

export const closeStoreFixture = () => {
	beforeEach(() => {
		fs.mkdirSync(otherSeat());
	});
};

export const writeBlankWindow = () => {
	const recorded = path.join(store(), "windows", "4.json");
	fs.mkdirSync(path.dirname(recorded), { recursive: true });
	fs.writeFileSync(
		recorded,
		JSON.stringify({
			hwnd: 4,
			profile: "Profile 1",
			session: null,
			startedChrome: false,
		}),
	);
	return recorded;
};
