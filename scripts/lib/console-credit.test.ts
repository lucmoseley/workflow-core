// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { main } from "../read-console-credit.js";
import { buildAgentsBranch, buildJobRow } from "./agents-stop-fake.ts";
import { buildAuthStatusBranch } from "./auth-status-fake.ts";
import { CHROME_TIMEOUT_MS_A_PAGE } from "./child-spawn.js";
import { PAIR_WAIT_MS } from "./chrome-profile.mts";
import { COMMAND_START_MS, OPEN_WAIT_MS } from "./chrome-windows.mts";
import {
	buildRunEnv,
	childDirFixture,
	readSeen,
	writeTurns,
} from "./claude-child-testkit.ts";
import { writeClaudeStub } from "./claude-stub.ts";
import {
	CONSOLE_SCHEMA,
	isConsoleReadDue,
	parseConsoleRead,
	readConsoleLog,
} from "./console-credit.js";
import { writeCostTable } from "./cost-table-testkit.ts";
import { buildResultRow } from "./headless-run-fake.ts";
import { LOGIN_CHECK_TIMEOUT_MS, launchAuthRefusal } from "./launch-auth.js";
import { seatBudget } from "./overflow-budget.js";
import { runInProcess } from "./run-in-process.js";

// ruled, #8541 Q3
const TURN_WAIT_MS = 60 * 60 * 1000;
// measured: a child's script starts on a shut Chrome, #8580
const CHILD_SCRIPT_RUNS = 9;
const ACCOUNT = "seat@example.com";
const ROW = {
	remainingUsd: 170.02,
	grantUsd: 200,
	grantedOn: "2026-10-28",
	expiresOn: "2099-12-01",
};
const PAGE = { page: "billing", signedInAs: ACCOUNT, credits: [ROW] };
const report = (page: unknown, subtype = "success") =>
	JSON.stringify({
		subtype,
		result: "I've read the billing page, so here is the result:",
		structured_output: page,
	});

describe("parseConsoleRead", () => {
	it("takes the rows of a Billing page signed in to the seat's account", () => {
		expect(parseConsoleRead(report(PAGE), ACCOUNT)).toEqual({ credits: [ROW] });
	});

	it("takes any case of the email", () => {
		const page = { ...PAGE, signedInAs: "SEAT@example.com" };
		expect(parseConsoleRead(report(page), ACCOUNT)).toEqual({ credits: [ROW] });
	});

	it("keeps only the row's four fields", () => {
		const page = { ...PAGE, credits: [{ ...ROW, note: "page text" }] };
		expect(parseConsoleRead(report(page), ACCOUNT)).toEqual({ credits: [ROW] });
	});

	it("takes a section with no rows as no credit", () => {
		expect(parseConsoleRead(report({ ...PAGE, credits: [] }), ACCOUNT)).toEqual(
			{ credits: [] },
		);
	});

	it.each<[string, string, string]>([
		["output that is no JSON", "not json", "no finished result"],
		[
			"a child stopped at its turn limit",
			report(PAGE, "error_max_turns"),
			"no finished result",
		],
		["a result with no report", report(undefined), "holds no report"],
		[
			"a sign-in page",
			report({ ...PAGE, page: "sign-in" }),
			"asked for a sign-in",
		],
		[
			"a browser that will not connect",
			report({ ...PAGE, page: "no-browser" }),
			"the Chrome extension did not connect",
		],
		[
			"another page",
			report({ ...PAGE, page: "other" }),
			"did not reach the Billing page",
		],
		[
			"another account",
			report({ ...PAGE, signedInAs: "other@example.com" }),
			"another account",
		],
		[
			"no account shown",
			report({ ...PAGE, signedInAs: null }),
			"another account",
		],
		[
			"no rows field",
			report({ page: "billing", signedInAs: ACCOUNT }),
			"do not parse",
		],
		...(
			[
				["a text amount", { remainingUsd: "$170.02" }],
				["more left than granted", { remainingUsd: 201 }],
				["a negative amount", { remainingUsd: -1 }],
				["a page-format date", { expiresOn: "12/1/2026" }],
				["a date no calendar holds", { expiresOn: "2026-02-31" }],
				["an expiry before its grant", { expiresOn: "2026-10-01" }],
			] as const
		).map(
			([name, over]) =>
				[
					name,
					report({ ...PAGE, credits: [{ ...ROW, ...over }] }),
					"do not parse",
				] as [string, string, string],
		),
	])("refuses %s", (_, stdout, says) => {
		const read = parseConsoleRead(stdout, ACCOUNT);
		expect(read).toEqual({ why: expect.stringContaining(says) });
	});

	it("refuses where the seat records no account", () => {
		expect(parseConsoleRead(report(PAGE), null)).toEqual({
			why: expect.stringContaining("names no account"),
		});
	});
});

describe("isConsoleReadDue", () => {
	const Now = 1_800_000_000_000;
	const Day = 24 * 3600 * 1000;
	const key = {
		dir: "/h/.claude3",
		kind: "overflow" as const,
		keyVar: "K",
		grantUsd: 200,
		cycleDay: 1,
	};
	const idle = {
		fit: 40,
		headroomUsd: 170,
		settledUsd: 0,
		reservedUsd: 0,
		creditUsd: 170,
		grantUsd: 200,
		readAt: Now - Day,
		expiresOn: null,
		creditsExpired: false,
		qUsd: 4,
		running: 0,
		cycleStart: 0,
		nextCycleStart: Now + Day,
		exhausted: false,
		freeAgain: "a newer Console reading",
		readFailure: null,
		lastAttemptAt: null,
		runningReadAt: null,
	};
	const buildSeat = (over: object = {}) =>
		({
			seat: "/h/.claude3",
			weekFull: false,
			sessionFull: false,
			...over,
		}) as Parameters<typeof isConsoleReadDue>[2][number];
	const due = (over: object, plan = [buildSeat()]) =>
		isConsoleReadDue(key, { ...idle, ...over }, plan, Now);

	it("holds off on a key out of use with credit left", () => {
		expect(due({})).toBe(false);
	});

	it.each([
		["the last read failed", { readFailure: "no" }],
		["a run is on the key", { running: 1 }],
		["the key has spent since the reading", { settledUsd: 0.5 }],
		["a credit refusal has marked it", { exhausted: true }],
		["what it holds will not fit a launch", { creditUsd: 3 }],
	])("reads where %s", (_, over) => {
		expect(due(over)).toBe(true);
	});

	it.each([
		["weekly-full", { weekFull: true }],
		["5-hour-full", { sessionFull: true }],
	])("holds off while the key's own plan seat is %s", (_, over) => {
		expect(due({ running: 1 }, [buildSeat(over)])).toBe(false);
	});

	it("holds off where the key's plan seat is not read", () => {
		expect(due({ running: 1 }, [buildSeat({ seat: "/h/.claude2" })])).toBe(
			false,
		);
	});

	it("reads at most once in 24 hours", () => {
		expect(due({ running: 1, lastAttemptAt: Now - Day + 1 })).toBe(false);
		expect(due({ running: 1, lastAttemptAt: Now - Day })).toBe(true);
	});
});

describe("read-console-credit.js", () => {
	let tmp: string;
	let planDir: string;
	const buildSeat = () => ({
		dir: planDir,
		kind: "overflow" as const,
		keyVar: "WFC_TEST_KEY",
		grantUsd: 200,
		cycleDay: 1,
	});
	const logFile = () =>
		path.join(tmp, "refill", ".overflow-ledger", "WFC_TEST_KEY.console.jsonl");
	const succeeded = (stdout: string) => () => ({
		status: 0,
		stdout,
		stderr: "",
	});

	beforeEach(() => {
		tmp = fs.mkdtempSync(path.join(os.tmpdir(), "console-credit-"));
		const home = path.join(tmp, "home");
		planDir = path.join(home, ".claude3");
		fs.mkdirSync(path.join(home, ".claude"), { recursive: true });
		fs.mkdirSync(planDir);
		fs.writeFileSync(
			path.join(planDir, ".claude.json"),
			JSON.stringify({ oauthAccount: { emailAddress: ACCOUNT } }),
		);
		fs.writeFileSync(
			path.join(home, ".claude", "refill-seats"),
			`${planDir}\n~/.claude3 api key=WFC_TEST_KEY grant=200 cycle-day=1\n`,
		);
		vi.stubEnv("HOME", home);
		vi.stubEnv("WFC_REFILL_DIR", path.join(tmp, "refill"));
	});

	afterEach(() => {
		fs.rmSync(tmp, { recursive: true, force: true });
	});

	it("gives the Chrome child time for its login check on top of its turn wait and its page's steps (#8615)", () => {
		const limits: number[] = [];
		main(["WFC_TEST_KEY"], {
			runChild: (_dir: string, timeoutMs: number) => {
				limits.push(timeoutMs);
				return succeeded(report(PAGE))();
			},
		});
		expect(limits).toEqual([
			TURN_WAIT_MS +
				LOGIN_CHECK_TIMEOUT_MS +
				CHROME_TIMEOUT_MS_A_PAGE +
				CHILD_SCRIPT_RUNS * COMMAND_START_MS +
				OPEN_WAIT_MS +
				PAIR_WAIT_MS,
		]);
	});

	it("logs a good read as the key's reading, on its plan seat", () => {
		const seen: string[] = [];
		const code = main(["WFC_TEST_KEY"], {
			runChild: (dir: string) => {
				seen.push(dir);
				return succeeded(report(PAGE))();
			},
		});
		expect(code).toBe(0);
		expect(seen).toEqual([planDir]);
		const log = readConsoleLog(buildSeat());
		expect(log.reading?.credits).toEqual([ROW]);
		expect(log.failure).toBeNull();
	});

	it.each([
		[
			"a child that fails",
			() => ({
				status: 1,
				stdout: "",
				stderr: "the browser did not answer\nmore",
			}),
			"the browser did not answer",
		],
		[
			"a sign-in page",
			succeeded(report({ ...PAGE, page: "sign-in" })),
			"asked for a sign-in",
		],
		[
			"a child that waited its turn, then gave no result",
			() => ({
				status: 1,
				stdout: "",
				stderr:
					"claude-child: waiting up to 3600 s to launch: Windows is short.\nclaude-child: waited 10 s to launch: Windows is short.\nclaude-child: the child ended with no result row.\n",
			}),
			"failed: claude-child: the child ended with no result row",
		],
	])("keeps the last reading through %s, and says why", (_, runChild, says) => {
		main(["WFC_TEST_KEY"], { runChild: succeeded(report(PAGE)) });
		const held = readConsoleLog(buildSeat()).reading;
		expect(main(["WFC_TEST_KEY"], { runChild })).toBe(1);
		const log = readConsoleLog(buildSeat());
		expect(log.reading).toEqual(held);
		expect(log.failure).toContain(says);
	});

	it.each([
		["the second read's credits", PAGE, 0, null],
		[
			"the failure where it never connects",
			{ ...PAGE, page: "no-browser" },
			1,
			"did not connect",
		],
	])(
		"reads once more, after a wait, where the extension had not connected, and logs %s (#8302)",
		(_, second, code, says) => {
			const steps: string[] = [];
			const pages = [{ ...PAGE, page: "no-browser" }, second];
			const runChild = () => {
				steps.push("read");
				return succeeded(report(pages.shift() ?? {}))();
			};
			const sleep = () => {
				steps.push("wait");
			};
			expect(main(["WFC_TEST_KEY"], { runChild, sleep })).toBe(code);
			expect(steps).toEqual(["read", "wait", "read"]);
			const { failure } = readConsoleLog(buildSeat());
			if (says === null) expect(failure).toBeNull();
			else expect(failure).toContain(says);
		},
	);

	it("clears the failure at the next good read", () => {
		main(["WFC_TEST_KEY"], {
			runChild: () => ({ status: 1, stdout: "", stderr: "no" }),
		});
		main(["WFC_TEST_KEY"], { runChild: succeeded(report(PAGE)) });
		expect(readConsoleLog(buildSeat()).failure).toBeNull();
	});

	it("skips a log row that holds no valid reading", () => {
		main(["WFC_TEST_KEY"], { runChild: succeeded(report(PAGE)) });
		fs.appendFileSync(
			logFile(),
			`${JSON.stringify({ at: 1, credits: [{ remainingUsd: "lots" }] })}\n`,
		);
		expect(readConsoleLog(buildSeat()).reading?.credits).toEqual([ROW]);
	});

	it("takes a started row as an attempt, not a reading", () => {
		fs.mkdirSync(path.dirname(logFile()), { recursive: true });
		fs.writeFileSync(
			logFile(),
			`${JSON.stringify({ at: 5, started: true })}\n`,
		);
		expect(readConsoleLog(buildSeat())).toEqual({
			reading: null,
			lastAttemptAt: 5,
			failure: null,
		});
	});

	it("refuses an unknown flag, reading nothing", () => {
		const runChild = () => {
			throw new Error("launched");
		};
		expect(main(["WFC_TEST_KEY", "--force"], { runChild })).toBe(2);
		expect(fs.existsSync(logFile())).toBe(false);
	});

	it("refuses a seat that is no overflow key, logging nothing", () => {
		const r = runInProcess(
			path.join(__dirname, "..", "read-console-credit.js"),
			[planDir],
		);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("no overflow seat");
		expect(fs.existsSync(logFile())).toBe(false);
	});

	it("gives the gate the anchored figure, and the failure, through seatBudget", () => {
		const root = path.join(tmp, "checkout");
		writeCostTable(root);
		main(["WFC_TEST_KEY"], { runChild: succeeded(report(PAGE)) });
		main(["WFC_TEST_KEY"], {
			runChild: () => ({
				status: 1,
				stdout: "",
				stderr: "the browser did not answer",
			}),
		});
		const claude = path.join(tmp, "claude");
		writeClaudeStub(claude, [
			buildAgentsBranch([buildJobRow("a-neighbour", "working")]),
		]);
		vi.stubEnv("WFC_CLAUDE_BIN", claude);
		vi.stubEnv("WFC_DISPATCH_ROOT", root);
		const budget = seatBudget(buildSeat(), root);
		vi.unstubAllEnvs();
		expect(budget).toMatchObject({
			creditUsd: 170.02,
			headroomUsd: 170.02,
			readFailure: expect.stringContaining("the browser did not answer"),
		});
	});

	it("keeps a logged-out seat's sign-in remedy whole in the logged failure — #7149 (the panel cut it mid-sentence)", () => {
		const bin = path.join(tmp, "claude-auth");
		fs.writeFileSync(bin, `#!/bin/bash\n${buildAuthStatusBranch()}\nexit 9\n`, {
			mode: 0o755,
		});
		const refusal = launchAuthRefusal({
			bin,
			env: {
				PATH: process.env.PATH,
				HOME: process.env.HOME,
				CLAUDE_CONFIG_DIR: planDir,
				WFC_FAKE_AUTH_NO_LOGIN: "1",
			},
			cwd: tmp,
			bg: false,
		});
		main(["WFC_TEST_KEY"], {
			runChild: () => ({
				status: 1,
				stdout: "",
				stderr: `claude-child: ${refusal}\n`,
			}),
		});
		expect(readConsoleLog(buildSeat()).failure).toContain(
			"claude-sign-in.mts --config-dir",
		);
	});

	it("logs a spent plan's own words where the child failed with nothing on stderr (#8302)", () => {
		main(["WFC_TEST_KEY"], {
			runChild: () => ({
				status: 1,
				stdout: JSON.stringify({
					subtype: "success",
					result: "You've hit your weekly limit · resets 12pm",
				}),
				stderr: "",
			}),
		});
		expect(readConsoleLog(buildSeat()).failure).toContain("weekly limit");
	});

	describe("on the real child", () => {
		childDirFixture();

		it("hands it the schema, and logs its report whatever prose the reply opens with", () => {
			writeTurns([[buildResultRow(JSON.parse(report(PAGE)))]]);
			const r = runInProcess(
				path.join(__dirname, "..", "read-console-credit.js"),
				["WFC_TEST_KEY"],
				{ env: buildRunEnv({ CLAUDE_CONFIG_DIR: planDir }) },
			);
			expect(r.stderr).toBe("");
			expect(r.status).toBe(0);
			const { argv } = readSeen();
			expect(JSON.parse(argv[argv.indexOf("--json-schema") + 1] ?? "")).toEqual(
				CONSOLE_SCHEMA,
			);
			expect(readConsoleLog(buildSeat()).reading?.credits).toEqual([ROW]);
		});
	});

	it("logs the real child's failure as a failed read", () => {
		const r = runInProcess(
			path.join(__dirname, "..", "read-console-credit.js"),
			["WFC_TEST_KEY"],
			{
				env: {
					...process.env,
					CLAUDE_CONFIG_DIR: planDir,
					MEMWATCH_MINUTE_LOG: path.join(tmp, "no-minutes.jsonl"),
					WFC_CLAUDE_BIN: path.join(tmp, "no-such-claude"),
				},
			},
		);
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("Chrome child failed");
		expect(readConsoleLog(buildSeat()).failure).toContain(
			"Chrome child failed",
		);
	});
});
