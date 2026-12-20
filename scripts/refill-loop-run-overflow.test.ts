// @vitest-environment node
// full-sweep-only: #5528
import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, onTestFinished } from "vitest";
import {
	buildAgentsBranch,
	buildJobRow,
	buildStopBranch,
} from "./lib/agents-stop-fake.ts";
import { readProcStartOf } from "./lib/arbiter-proc.js";
import { writeClaudeStub } from "./lib/claude-stub.ts";
import { writeCostTable } from "./lib/cost-table-testkit.ts";
import { record as recordDispatch } from "./lib/dispatch-ledger.js";
import { writeHeadlessRun } from "./lib/headless-runs-testkit.ts";
import { killGroup, startOrphan } from "./lib/process-fixture.ts";
import {
	at,
	buildLoopEnv,
	dir,
	polled,
	readLines,
	refillSandbox,
	repo,
	run,
	runTicks,
	scripts,
	seat,
	settled,
	stub,
	updateControl,
	weekAt,
	writeKeyCostTable,
} from "./lib/refill-loop-run-testkit.ts";
import { runInProcessAsync } from "./lib/run-in-process.js";
import { ceilingsOf } from "./lib/seat-reading.js";
import { readProgramLibs } from "./lib-closure-fixture.ts";

refillSandbox();

const overflowSeat = () => seat;

const writeSeatFile = (grant: number | null) => {
	fs.mkdirSync(at(".claude"), { recursive: true });
	fs.writeFileSync(
		at(".claude/refill-seats"),
		`${seat}\n${grant === null ? "" : `${overflowSeat()} api key=WFC_TEST_KEY grant=${grant} cycle-day=20\n`}`,
	);
};

const runDry = () => {
	writeKeyCostTable();
	return runInProcessAsync(path.join(scripts, "refill-loop.js"), ["dry-run"], {
		cwd: dir,
		env: buildLoopEnv({ FAKE_SLOTS: "1" }),
	});
};

describe("a dry run with overflow seats (#2611)", () => {
	const dispatch = () =>
		`${path.join(scripts, "dispatch-sessions.js")} opus /implement 5`;

	it("prints the headless dispatch on the overflow seat once the plan seat is weekly-full", async () => {
		weekAt(100);
		writeSeatFile(200);
		const r = await runDry();
		expect(r.stdout).toContain(
			`would run in ${repo} on overflow seat ${overflowSeat()}, each member billed to key=WFC_TEST_KEY: ${dispatch()}`,
		);
		expect(r.stdout).toMatch(/^dry run: /m);
		expect(readLines(at("dispatches"))).toEqual([]);
	});
});

describe("an overflow session's allowance on the real tick (#3698)", () => {
	const job = "0000c001";
	const sessionId = `s-${job}`;

	beforeEach(() => {
		writeSeatFile(200);
		writeKeyCostTable();
		writeClaudeStub(at("claude"), [
			buildAgentsBranch([
				buildJobRow(job, "working", { sessionId, name: "Overflow · job" }),
			]),
			buildStopBranch(at("stops")),
		]);
		recordDispatch({
			issues: [5],
			model: "opus",
			prompt: "/implement 5",
			root: repo,
			jobId: job,
			overflow: { keyVar: "WFC_TEST_KEY", allowanceUsd: 50, sessionId },
		});
	});

	const writeTranscript = (inputTokens: number) => {
		const file = path.join(
			overflowSeat(),
			"projects",
			"-fixture",
			`${sessionId}.jsonl`,
		);
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.writeFileSync(
			file,
			`${JSON.stringify({
				type: "assistant",
				requestId: "r1",
				message: {
					model: "claude-opus-5-5",
					usage: { input_tokens: inputTokens },
				},
			})}\n`,
		);
	};

	const stoppedTick = () => {
		updateControl({ stopRequested: true });
		return settled(run(0, { WFC_DISPATCH_ROOT: repo }), "run asked to stop");
	};

	it("stops one past it under its seat's dir, naming spend and allowance", async () => {
		writeTranscript(15_000_000);
		const r = await stoppedTick();
		expect(r.status).toBe(0);
		expect(r.stdout).toContain(
			`stopped overflow session Overflow · job (${job}) on ${overflowSeat()} key=WFC_TEST_KEY: spent $60.00 of its $50.00 allowance`,
		);
		expect(readLines(at("stops"))).toEqual([`stop ${job}`]);
	});

	describe("once it ended on its own, on its next headless run (#4174)", () => {
		const next = "0000c002";
		let pid: number;

		beforeEach(() => {
			writeClaudeStub(at("claude"), [
				buildAgentsBranch([buildJobRow("0000c0ff", "working")]),
				buildStopBranch(at("stops")),
			]);
			writeHeadlessRun(dir, job, sessionId, { live: false });
			writeTranscript(15_000_000);
			pid = startOrphan("sleep", "60");
			onTestFinished(() => killGroup(pid));
		});

		const writeNextRun = (over: Record<string, unknown> = {}) =>
			writeHeadlessRun(dir, next, sessionId, {
				pid,
				pgid: pid,
				procStart: readProcStartOf(pid),
				...over,
			});

		it("leaves the founder's reply running, whatever the session spent", async () => {
			writeNextRun({ founderReply: true });
			const r = await stoppedTick();
			expect(r.status).toBe(0);
			expect(r.stdout).not.toMatch(/overflow (session|allowances)/);
			expect(readProcStartOf(pid)).not.toBeNull();
		});

		it("stops the loop's resume past it", async () => {
			writeNextRun();
			const r = await stoppedTick();
			expect(r.stdout).toContain(
				`stopped overflow session ${next} on ${overflowSeat()} key=WFC_TEST_KEY: spent $60.00 of its $50.00 allowance`,
			);
			expect(readProcStartOf(pid)).toBeNull();
			expect(readLines(at("stops"))).toEqual([]);
		});

		it("leaves the loop's resume running past it on a reply's spend alone (#4668)", async () => {
			const t = (hhmm: string) => `2026-01-01T${hhmm}:00.000Z`;
			const request = (id: string, stamp: string, inputTokens: number) =>
				JSON.stringify({
					type: "assistant",
					requestId: id,
					timestamp: stamp,
					message: {
						model: "claude-opus-5-5",
						usage: { input_tokens: inputTokens },
					},
				});
			fs.writeFileSync(
				path.join(overflowSeat(), "projects", "-fixture", `${sessionId}.jsonl`),
				`${request("r1", t("00:00"), 10_000_000)}\n${request("r2", t("01:30"), 3_750_000)}\n`,
			);
			writeHeadlessRun(dir, "0000c003", sessionId, {
				live: false,
				keyVar: "WFC_TEST_KEY",
				founderReply: true,
				launchedAt: Date.parse(t("01:00")),
			});
			writeNextRun({
				keyVar: "WFC_TEST_KEY",
				launchedAt: Date.parse(t("02:00")),
			});
			const r = await stoppedTick();
			expect(r.status).toBe(0);
			expect(r.stdout).not.toMatch(/overflow (session|allowances)/);
			expect(readProcStartOf(pid)).not.toBeNull();
		});
	});
});

describe("a due Console read on the real tick (#4071)", () => {
	const consoleLogFile = () =>
		at(".overflow-ledger/WFC_TEST_KEY.console.jsonl");
	const runnerCallsFile = () => at("console-runs");
	const dueReadTick = () => settled(runTicks(1, 0), "run with a due read");

	beforeEach(() => {
		writeSeatFile(2);
		writeKeyCostTable();
		stub(
			"read-console-credit.js",
			`require("node:fs").appendFileSync(${JSON.stringify(runnerCallsFile())}, process.argv[2] + "\\n");\n`,
		);
	});

	it("starts the read, its started row written", async () => {
		expect((await dueReadTick()).status).toBe(0);
		await polled(
			() => readLines(runnerCallsFile()).length > 0,
			"the runner to start",
		);
		expect(readLines(runnerCallsFile())).toEqual(["WFC_TEST_KEY"]);
		expect(readLines(consoleLogFile()).map((l) => JSON.parse(l))).toEqual([
			{ at: expect.any(Number), started: true },
		]);
	});

	it("starts none where its started row will not write", async () => {
		fs.mkdirSync(path.dirname(consoleLogFile()), { recursive: true });
		fs.symlinkSync(at("no-such-dir/log"), consoleLogFile());
		const r = await dueReadTick();
		expect(r.status).toBe(0);
		expect(r.stdout).toContain(
			`console read of ${overflowSeat()} key=WFC_TEST_KEY: not started (`,
		);
		expect(readLines(runnerCallsFile())).toEqual([]);
	});
});

describe("a daemon whose cwd is outside every checkout (#2937)", () => {
	beforeEach(() => {
		for (const f of [
			"allowance.js",
			...readProgramLibs("allowance.js").map((l) => `lib/${l}`),
		])
			fs.copyFileSync(path.join(__dirname, f), path.join(scripts, f));
		weekAt(ceilingsOf({}).week);
	});

	const writeTable = (root: string) =>
		writeCostTable(root, {
			meanUsd: 0.01,
			quantilesUsd: [0.01, 0.01],
			tailRemainderUsd: 0.01,
		});

	const dryRun = () => {
		const env = buildLoopEnv({ FAKE_SLOTS: "1" });
		delete env.CLAUDE_PROJECT_DIR;
		delete env.WFC_REPO_ROOT;
		delete env.WFC_SESSION_COST_TABLE;
		return runInProcessAsync(
			path.join(scripts, "refill-loop.js"),
			["dry-run"],
			{ cwd: dir, env },
		);
	};

	it("sizes the warned seat from the served checkout's cost table", async () => {
		writeTable(repo);
		const r = await dryRun();
		expect(r.status).toBe(0);
		expect(r.stdout).not.toContain("unsized");
		expect(r.stdout).toContain(`would run in ${repo} on ${seat}`);
	});
});
