// @vitest-environment node
// full-sweep-only: #5528
import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import {
	buildAgentsBranch,
	buildJobRow,
	buildStopBranch,
	type Row,
} from "./lib/agents-stop-fake.ts";
import { writeClaudeStub } from "./lib/claude-stub.ts";
import { buildPrintedAnswer, stubGhRoutes } from "./lib/gh-stub.ts";
import { parkedPromptOf } from "./lib/loop-prompts.js";
import {
	at,
	buildLoopEnv,
	fakeResumeClaude,
	LISTED,
	launchState,
	markerPath,
	readLines,
	refillSandbox,
	repo,
	requestStop,
	run,
	runTicks,
	scripts,
	seat,
	settled,
	stub,
	ticked,
	writesCopyRecord,
	writesWokenRecord,
} from "./lib/refill-loop-run-testkit.ts";
import { parseHoldId } from "./lib/repo-hold-fixture.ts";
import { runInProcess } from "./lib/run-in-process.js";
import { shellQuote } from "./lib/sh-quote.mts";
import {
	buildShortlist,
	buildShortlistRow,
	buildShortlistStub,
} from "./lib/shortlist-fake.ts";

refillSandbox();

const PARKED_PROMPT = parkedPromptOf(undefined);

describe("a parked launch (#2699)", () => {
	const Job = "job7";
	const blockedRow = buildJobRow(Job, "blocked");
	const SeededJob = {
		state: "blocked",
		detail: "needs your decision",
		tempo: "blocked",
		inFlight: { tasks: 0, queued: 0, kinds: [], drainableMonitors: 0 },
		needs: "Which key should it use?",
		cliVersion: "2.1.309",
		sessionId: "s-job7",
	};
	const job7Dir = () => path.join(seat, "jobs", Job);
	const jobFile = () => path.join(job7Dir(), "state.json");

	beforeEach(() => {
		const control = JSON.parse(
			fs.readFileSync(at(".refill-loop-control.json"), "utf8"),
		);
		fs.writeFileSync(
			at(".refill-loop-control.json"),
			JSON.stringify({
				...control,
				scope: { mode: "away", repos: [repo], goal: null },
			}),
		);
		fs.writeFileSync(
			path.join(repo, ".claude", "workflow-core.json"),
			JSON.stringify({ tracker: "o/r" }),
		);
		const transcript = at("transcript.jsonl");
		fs.writeFileSync(
			transcript,
			`${[
				{
					type: "assistant",
					message: { content: [{ type: "text", text: "Which key?" }] },
				},
			]
				.map((r) => JSON.stringify(r))
				.join("\n")}\n`,
		);
		fs.mkdirSync(path.dirname(jobFile()), { recursive: true });
		fs.writeFileSync(
			jobFile(),
			JSON.stringify({ ...SeededJob, cwd: repo, linkScanPath: transcript }),
		);
		fs.writeFileSync(
			at(".refill-loop-state.json"),
			JSON.stringify({
				launches: [
					{
						root: repo,
						issues: [7],
						prompt: "/implement 7",
						seat,
						jobId: Job,
						launchedAt: Date.now() - 10 * 60 * 1000,
						finishedAt: null,
					},
				],
			}),
		);
		fs.writeFileSync(
			at("gh"),
			`#!/bin/bash\nprintf '%s\\n' "$*" >> ${shellQuote(at("gh-calls"))}\n`,
			{ mode: 0o755 },
		);
	});

	const fakeClaude = (listing: Row[] | null) =>
		writeClaudeStub(at("claude"), [
			buildAgentsBranch(listing),
			buildStopBranch(at("stops")),
		]);

	const startRun = (gh = at("gh")) => run(0, { WFC_GH: gh });

	const twoTicks = async (gh?: string) => {
		const running = startRun(gh);
		await ticked(1);
		requestStop();
		return settled(running, "run with a parked launch");
	};

	const oneTick = () =>
		settled(runTicks(1, 0, { WFC_GH: at("gh") }), "run with a parked launch");

	const parkComment = (cause: string) =>
		expect.stringMatching(
			new RegExp(
				`^issue comment 7 --repo o/r --body Refill loop: stopped ${cause} park repo /implement 7 \\(away mode, blocked since [^)]+\\); labelled parked: #7\\. The conversation is kept: \`claude attach\` reopens it\\.$`,
			),
		);

	describe("whose session has left the listing (#3940)", () => {
		const Unlabel = "issue edit 7 --repo o/r --remove-label parked";
		const buildReply = (text: string) => ({
			type: "assistant",
			timestamp: new Date().toISOString(),
			message: { content: [{ type: "text", text }] },
		});

		const transcript = () => path.join(seat, "projects", "p", "s-job7.jsonl");

		const writeMarkerAMinuteOld = (file: string, text: string) => {
			fs.mkdirSync(path.dirname(file), { recursive: true });
			fs.writeFileSync(file, text);
			const parkedAt = new Date(Date.now() - 60_000);
			fs.utimesSync(file, parkedAt, parkedAt);
		};

		const parkedAMinuteAgo = () => {
			writeMarkerAMinuteOld(
				markerPath("s-job7"),
				`seat ${seat}\njob ${Job}\n7\n`,
			);
			fs.mkdirSync(path.dirname(transcript()), { recursive: true });
		};

		it("takes the label and the marker off where it ended unblocked, as after a `!` answer", async () => {
			parkedAMinuteAgo();
			fs.writeFileSync(
				transcript(),
				`${JSON.stringify(buildReply("Merged.\n\nresult: closed #7"))}\n`,
			);
			fakeClaude([LISTED]);
			const r = await oneTick();
			expect(r.status).toBe(0);
			expect(readLines(at("gh-calls"))).toContain(Unlabel);
			expect(fs.existsSync(markerPath("s-job7"))).toBe(false);
			expect(r.stdout).toContain("ended unblocked: parked off #7");
		});

		it("keeps the label, logged, where its transcript will not read", async () => {
			parkedAMinuteAgo();
			fs.mkdirSync(transcript());
			fakeClaude([LISTED]);
			const r = await twoTicks();
			expect(r.status).toBe(0);
			expect(readLines(at("gh-calls"))).not.toContain(Unlabel);
			expect(r.stdout).toContain("transcript unread for s-job7");
		});
	});

	it("takes the label off a closed issue however it closed, each tick (#3940)", async () => {
		fs.mkdirSync(at("gh-routes"), { recursive: true });
		const { gh } = stubGhRoutes(
			at("gh-routes"),
			{
				"issue list --repo o/r --state closed --label parked *":
					buildPrintedAnswer('[{"number":12}]'),
				"*": buildPrintedAnswer(),
			},
			{ log: at("gh-calls") },
		);
		fakeClaude([LISTED, blockedRow]);
		const r = await twoTicks(gh);
		expect(r.status).toBe(0);
		expect(readLines(at("gh-calls"))).toContain(
			"issue edit 12 --repo o/r --remove-label parked",
		);
		expect(r.stdout).toContain("closed o/r#12: parked off");
	});

	it("logs a closed-parks list that will not read, and ticks on (#3940)", async () => {
		fs.mkdirSync(at("gh-routes"), { recursive: true });
		const { gh } = stubGhRoutes(
			at("gh-routes"),
			{
				"issue list --repo o/r --state closed --label parked *": {
					status: 1,
					stdout: "",
					stderr: "HTTP 502\n",
				},
				"*": buildPrintedAnswer(),
			},
			{ log: at("gh-calls") },
		);
		fakeClaude([LISTED, blockedRow]);
		const r = await twoTicks(gh);
		expect(r.status).toBe(0);
		expect(r.stdout).toContain("closed parks unread in o/r");
	});

	it("stops an away question park once, labels its ticket parked and logs it", async () => {
		fakeClaude([LISTED, blockedRow]);
		const r = await twoTicks();
		expect(r.status).toBe(0);
		expect(readLines(at("ticks")).length).toBeGreaterThanOrEqual(2);
		expect(readLines(at("stops"))).toEqual([`stop ${Job}`]);
		expect(readLines(at("gh-calls"))).toContain(
			"issue edit 7 --repo o/r --add-label parked",
		);
		expect(readLines(at("gh-calls"))).toContainEqual(parkComment("QUESTION"));
		expect(r.stdout).toMatch(
			/stopped QUESTION park repo \/implement 7 \(away mode, blocked since [^)]+\); labelled parked: #7/,
		);
		expect(launchState()).toMatchObject({
			parked: true,
			block: { cause: "QUESTION" },
		});
		expect(launchState().parkStopped).toEqual(expect.any(Number));
		expect(readLines(markerPath("s-job7"))).toEqual([
			`seat ${seat}`,
			`job ${Job}`,
			`cwd ${repo}`,
			"cause QUESTION",
			"7",
		]);
	});

	it("gives a session attached to a repo hold the ordinary park act, its ticket labelled parked (#3858)", async () => {
		const holdCli = (args: string[], jobDir: string) =>
			runInProcess(path.join(__dirname, "repo-hold.js"), args, {
				cwd: repo,
				env: buildLoopEnv({
					CLAUDE_PROJECT_DIR: repo,
					CLAUDE_JOB_DIR: jobDir,
					CLAUDE_CODE_SESSION_ID: "",
				}),
			});
		const raised = holdCli(
			["raise", "--act", "repair main", "--issue", "12", "--clear-issue", "12"],
			path.join(seat, "jobs", "raiser"),
		);
		const id = parseHoldId(raised.stdout);
		const attached = holdCli(["attach", id], job7Dir());
		expect(attached.status, attached.stderr).toBe(0);
		fakeClaude([LISTED, blockedRow]);

		const r = await twoTicks();

		expect(r.status).toBe(0);
		expect(readLines(at("stops"))).toEqual([`stop ${Job}`]);
		expect(readLines(at("gh-calls"))).toContain(
			"issue edit 7 --repo o/r --add-label parked",
		);
		expect(readLines(at("gh-calls"))).toContainEqual(parkComment("QUESTION"));
		expect(readLines(markerPath("s-job7"))).toContain("7");
		expect(
			readLines(at(".refill-loop.log")).filter((l) =>
				l.includes(`repo hold attached: ${id}`),
			),
		).toHaveLength(1);
		const listed = holdCli(["list"], "").stdout;
		expect(listed).toContain(`sessions: raiser, ${Job}`);
	});
});

describe("a parked ticket in a normal-mode loop (#3621)", () => {
	const Job = "job5";
	const ParkedRun = "run with a parked ticket";

	const seed = (parker = true, parkSeat = seat) => {
		stub(
			"pick-next.js",
			buildShortlistStub(
				buildShortlist({
					frontier: [
						buildShortlistRow({
							labels: ["takes:implement", "parked"],
							parkedAt: "2026-10-28T07:41:00Z",
						}),
					],
				}),
			),
		);
		if (!parker) return;
		writeMarker(`seat ${parkSeat}\njob ${Job}\ncwd ${repo}\n5\n`);
		const jobDir = path.join(parkSeat, "jobs", Job);
		fs.mkdirSync(jobDir, { recursive: true });
		fs.writeFileSync(
			path.join(jobDir, "state.json"),
			JSON.stringify({ state: "stopped", sessionId: "s-job5", cwd: repo }),
		);
	};

	const writeMarker = (text: string) => {
		const file = markerPath("s-job5");
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.writeFileSync(file, text);
	};

	const stopOnResume = () =>
		`node ${shellQuote(path.join(scripts, "request-stop.js"))};`;

	const launches = () =>
		JSON.parse(fs.readFileSync(at(".refill-loop-state.json"), "utf8")).launches;

	const wakesInPlace = () =>
		fakeResumeClaude(
			Job,
			[LISTED],
			`${stopOnResume()} ${writesWokenRecord(path.join(seat, "jobs", Job, "state.json"), "s-job5")}`,
			{ resumeAs: "woke" },
		);

	it("resumes the session that parked it, in place, from its marker though the loop never launched it, and dispatches nothing", async () => {
		seed();
		wakesInPlace();
		const r = await settled(run(1), ParkedRun);
		expect(r.status).toBe(0);
		expect(readLines(at("calls"))).toEqual([
			`--bg --resume s-job5 ${PARKED_PROMPT}`,
		]);
		expect(readLines(at("dispatches"))).toEqual([]);
		expect(r.stdout).toContain(
			`resumed parked ${path.basename(repo)} /implement 5, woken in place`,
		);
		expect(launches().at(-1)).toMatchObject({
			root: repo,
			issues: [5],
			seat,
			jobId: Job,
			finishedAt: null,
			sessionId: "s-job5",
		});
	});

	it("resumes a park on the prompt its marker's cause picks, noting one with nothing to repeat (#3949)", async () => {
		seed();
		writeMarker(`seat ${seat}\njob ${Job}\ncwd ${repo}\ncause LIMIT\n5\n`);
		wakesInPlace();
		const r = await settled(run(1), ParkedRun);
		expect(r.status).toBe(0);
		expect(readLines(at("calls"))).toEqual([
			`--bg --resume s-job5 ${parkedPromptOf("LIMIT")}`,
		]);
		expect(launches().at(-1).nothingToRepeat).toBe(true);
	});

	it("hands the old session's marker to the copy, whose typing or ending then takes the label off (#3940)", async () => {
		seed();
		fakeResumeClaude(
			Job,
			[LISTED],
			`${stopOnResume()} ${writesCopyRecord(JSON.stringify({ state: "working", sessionId: "s-copy" }))}`,
		);
		const r = await settled(run(1), ParkedRun);
		expect(r.status).toBe(0);
		expect(fs.existsSync(markerPath("s-job5"))).toBe(false);
		expect(readLines(markerPath("s-copy"))).toEqual(
			expect.arrayContaining([`seat ${seat}`, `cwd ${repo}`, "5"]),
		);
	});

	it("keeps the old session's marker, logged, where the copy's will not write (#3940)", async () => {
		seed();
		fs.mkdirSync(markerPath("s-copy"));
		fakeResumeClaude(
			Job,
			[LISTED],
			`${stopOnResume()} ${writesCopyRecord(JSON.stringify({ state: "working", sessionId: "s-copy" }))}`,
		);
		const r = await settled(run(1), ParkedRun);
		expect(r.status).toBe(0);
		expect(fs.existsSync(markerPath("s-job5"))).toBe(true);
		expect(r.stdout).toContain("marker of s-job5 not moved");
	});

	it("launches afresh on its takes: command where the resume names no job", async () => {
		seed();
		fakeResumeClaude(Job, [LISTED]);
		fs.writeFileSync(at("bg-stdout"), "");
		fs.writeFileSync(at("bg-stderr"), "");
		const r = await settled(run(1), ParkedRun);
		expect(r.status).toBe(0);
		expect(readLines(at("calls"))).toEqual([
			`--bg --resume s-job5 ${PARKED_PROMPT}`,
		]);
		expect(readLines(at("dispatches"))).toEqual(["opus /implement 5"]);
		expect(r.stdout).toMatch(
			/parked .* \/implement 5 not resumed: the launcher never said what it started/,
		);
	});
});
