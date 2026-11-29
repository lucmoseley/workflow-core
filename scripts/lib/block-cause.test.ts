// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
	blockCause,
	hasEndedUnblocked,
	hasFounderTypedSinceApiStop,
	hasRepliedSince,
	isResumedSinceApiStop,
	resumedIdleSince,
} from "./block-cause.js";
import { API_PROMPT, HOLD_PROMPT, scriptPrompt } from "./loop-prompts.js";

const hasTurnSinceApiStop = (
	rows: unknown,
	timeline: unknown,
	since?: number,
) => isResumedSinceApiStop(null, { rows, timeline, since });

const buildRow = (over: Record<string, unknown> = {}) => ({
	pid: 2_339_100,
	id: "bd329336",
	kind: "background",
	sessionId: "bd329336-98e9-4bb4-a9b8-05f9be3ce018",
	status: "idle",
	state: "blocked",
	...over,
});

const buildJob = (over: Record<string, unknown> = {}) => ({
	state: "blocked",
	detail: "settings.json edit rejected: validator disallows `foo` key",
	tempo: "blocked",
	inFlight: { tasks: 0, queued: 0, kinds: [], drainableMonitors: 0 },
	needs: "Tell me which key to use instead of foo",
	cliVersion: "2.1.309",
	...over,
});

const buildToolUse = (name: string) => ({
	type: "assistant",
	isSidechain: false,
	message: { content: [{ type: "tool_use", id: "toolu_1", name }] },
});
const toolResult = {
	type: "user",
	isSidechain: false,
	message: { content: [{ type: "tool_result", tool_use_id: "toolu_1" }] },
};
const buildApiErrorRow = (error: string, text: string) => ({
	type: "assistant",
	isSidechain: false,
	isApiErrorMessage: true,
	error,
	message: { content: [{ type: "text", text }] },
});

const tail = [buildToolUse("Read"), toolResult];

const cause = (r: unknown, j: unknown, t: unknown = tail) =>
	blockCause({ row: r, job: j, tail: t });

describe("a permission prompt", () => {
	it("reads off the listing's waitingFor (rule 1)", () => {
		for (const waitingFor of [
			"permission prompt",
			"sandbox request",
			"worker request",
		])
			expect(
				cause(buildRow({ status: "waiting", waitingFor }), buildJob()),
			).toEqual({
				cause: "PERMISSION",
			});
	});

	it("reads off the job record's approve needs, as 2.1.309 writes it (rule 2)", () => {
		const live = buildJob({
			state: "working",
			detail: "Reading .claude/settings.json",
			needs:
				"approve Update: /home/lucmo/workflow-core/.claude/tmp/permcheck-3011bcba/.claude/settings.json",
		});
		expect(cause(buildRow(), live)).toEqual({ cause: "PERMISSION" });
	});

	it("never reads a model's approve-shaped ask as a prompt", () => {
		expect(
			cause(buildRow(), buildJob({ needs: "approve Deploy: the release?" })),
		).toEqual({ cause: "QUESTION" });
	});

	it("reads off a transcript tool_use with no result and no task in flight (rule 3)", () => {
		expect(
			cause(buildRow(), buildJob(), [...tail, buildToolUse("Edit")]),
		).toEqual({
			cause: "PERMISSION",
		});
		const busy = buildJob({
			inFlight: { tasks: 1, queued: 0, kinds: [], drainableMonitors: 0 },
		});
		expect(cause(buildRow(), busy, [...tail, buildToolUse("Edit")])).toEqual({
			cause: "QUESTION",
		});
	});

	it("wins over a stale question's needs", () => {
		const stale = buildJob({ block: { questions: [{ question: "Which?" }] } });
		expect(
			cause(
				buildRow({ status: "waiting", waitingFor: "permission prompt" }),
				stale,
			),
		).toEqual({ cause: "PERMISSION" });
	});
});

describe("a question the harness poses (rule 4)", () => {
	it("reads input needed, an AskUserQuestion block or a plan approval", () => {
		expect(
			cause(
				buildRow({ status: "waiting", waitingFor: "input needed" }),
				buildJob(),
			),
		).toEqual({ cause: "QUESTION" });
		expect(
			cause(
				buildRow(),
				buildJob({ block: { questions: [{ question: "Which?" }] } }),
			),
		).toEqual({ cause: "QUESTION" });
		expect(
			cause(buildRow(), buildJob({ state: "working", needs: "approve plan" })),
		).toEqual({ cause: "QUESTION" });
	});
});

describe("a session locked out by its guards (#4228)", () => {
	const Refusal =
		"guard-anthropic-report could not judge this call, and it fails closed: Lexer is not defined";
	const buildCall = (id: string, command: string) => ({
		type: "assistant",
		isSidechain: false,
		message: {
			content: [{ type: "tool_use", id, name: "Bash", input: { command } }],
		},
	});
	const buildResult = (id: string, content: unknown, isError = true) => ({
		type: "user",
		isSidechain: false,
		message: {
			content: [
				{ type: "tool_result", tool_use_id: id, content, is_error: isError },
			],
		},
	});
	const refused = (id: string) =>
		buildResult(
			id,
			`PreToolUse:Bash hook error: ${Refusal}\n\nguard-x ${Refusal}`,
		);
	const asked = {
		type: "assistant",
		isSidechain: false,
		message: {
			content: [
				{ type: "text", text: "needs input: guards refuse every call" },
			],
		},
	};
	const waiting = buildRow({ status: "waiting", waitingFor: "input needed" });

	it("reads only fail-closed refusals then needs input: as LOCKED_OUT, keeping the first refusal and its call", () => {
		const locked = [
			buildCall("t1", "node scripts/claim-issue.js 7"),
			refused("t1"),
			buildCall("t2", "ls"),
			refused("t2"),
			asked,
		];
		expect(cause(waiting, buildJob(), locked)).toEqual({
			cause: "LOCKED_OUT",
			lockout: {
				refusal: Refusal,
				call: {
					tool_name: "Bash",
					tool_input: { command: "node scripts/claim-issue.js 7" },
				},
			},
		});
	});

	it("reads a passed call before the refusal as QUESTION", () => {
		const reached = [
			buildCall("t1", "ls"),
			buildResult("t1", "README.md", false),
			buildCall("t2", "ls"),
			refused("t2"),
			asked,
		];
		expect(cause(waiting, buildJob(), reached)).toEqual({ cause: "QUESTION" });
	});

	it("reads refusals none of which is a fault's as QUESTION", () => {
		const denied = [
			buildCall("t1", "rm -rf x"),
			buildResult("t1", "PreToolUse:Bash hook error: Refused: rule:x"),
			asked,
		];
		expect(cause(waiting, buildJob(), denied)).toEqual({ cause: "QUESTION" });
	});

	it("keeps no call where the refused one is not in the transcript", () => {
		expect(cause(waiting, buildJob(), [refused("t9"), asked])).toEqual({
			cause: "LOCKED_OUT",
			lockout: { refusal: Refusal, call: null },
		});
	});

	it("reads a passed call before any other loop prompt as QUESTION", () => {
		const reached = [
			buildCall("t0", "ls"),
			buildResult("t0", "README.md", false),
			{
				type: "user",
				isSidechain: false,
				message: { content: API_PROMPT },
			},
			buildCall("t1", "git status"),
			refused("t1"),
			asked,
		];
		expect(cause(waiting, buildJob(), reached)).toEqual({ cause: "QUESTION" });
	});

	describe("after the loop resumed it off the hold", () => {
		const resumed = [
			buildCall("t1", "node scripts/claim-issue.js 7"),
			refused("t1"),
			asked,
			{
				type: "user",
				isSidechain: false,
				message: { content: HOLD_PROMPT },
			},
		];

		it("reads the refusal and call it meets since, not the cleared one's", () => {
			const relocked = [
				...resumed,
				buildCall("t2", "git status"),
				buildResult(
					"t2",
					"PreToolUse:Bash hook error: Guard code missing: no x",
				),
				asked,
			];
			expect(cause(waiting, buildJob(), relocked)).toEqual({
				cause: "LOCKED_OUT",
				lockout: {
					refusal: "Guard code missing: no x",
					call: { tool_name: "Bash", tool_input: { command: "git status" } },
				},
			});
		});

		it("reads QUESTION where it has called nothing since", () => {
			expect(cause(waiting, buildJob(), [...resumed, asked])).toEqual({
				cause: "QUESTION",
			});
		});
	});

	it("reads the shim's exit-2 refusal past the command the harness names", () => {
		const shim = [
			buildCall("t1", "ls"),
			buildResult("t1", [
				{
					type: "text",
					text: 'PreToolUse:Bash hook error: [node "$CLAUDE_PROJECT_DIR"/scripts/run-pinned-guards.js x]: Guard code missing: no x\nThe repair',
				},
			]),
		];
		expect(cause(waiting, buildJob(), shim)).toMatchObject({
			cause: "LOCKED_OUT",
			lockout: { refusal: "Guard code missing: no x" },
		});
	});
});

describe("a seat or plan limit (rule 5)", () => {
	it("reads off the detail, the needs or the transcript's rate_limit row", () => {
		expect(
			cause(
				buildRow(),
				buildJob({ detail: "You've reached your Fable limit" }),
			),
		).toEqual({ cause: "LIMIT" });
		expect(
			cause(
				buildRow(),
				buildJob({ needs: "usage limit reached — check plan" }),
			),
		).toEqual({ cause: "LIMIT" });
		expect(
			cause(buildRow(), buildJob({ detail: null, needs: null }), [
				buildApiErrorRow(
					"rate_limit",
					"You've hit your session limit · resets 7:40pm (Asia/Singapore)",
				),
			]),
		).toEqual({ cause: "LIMIT", bar: "5-hour" });
	});

	it("names the bar the limit text names, and none where it names neither", () => {
		expect(
			cause(
				buildRow(),
				buildJob({ detail: "You've hit your session limit · resets 6pm" }),
			),
		).toEqual({ cause: "LIMIT", bar: "5-hour" });
		expect(
			cause(
				buildRow(),
				buildJob({ detail: "You've hit your weekly limit · resets Oct 24" }),
			),
		).toEqual({ cause: "LIMIT", bar: "weekly" });
		expect(
			cause(buildRow(), buildJob({ detail: null, needs: null }), [
				buildApiErrorRow("rate_limit", "You've hit your weekly limit"),
			]),
		).toEqual({ cause: "LIMIT", bar: "weekly" });
		expect(
			cause(buildRow(), buildJob({ detail: "You've hit your limit" })),
		).toEqual({
			cause: "LIMIT",
		});
	});
});

describe("an API error", () => {
	it("reads auth off the detail, the needs or the error (rule 6)", () => {
		const auth = { cause: "API_ERROR", sub: "auth" };
		expect(
			cause(buildRow(), buildJob({ detail: "Login expired · Run /login" })),
		).toEqual(auth);
		expect(
			cause(buildRow(), buildJob({ needs: "login required — run /login" })),
		).toEqual(auth);
		expect(
			cause(buildRow(), buildJob({ detail: null, needs: null }), [
				buildApiErrorRow("authentication_failed", "Please run /login"),
			]),
		).toEqual(auth);
	});

	it("reads a Cloudflare 403 tagged authentication_failed as transient, not auth (#5164)", () => {
		const transient = { cause: "API_ERROR", sub: "transient" };
		const page =
			"Please run /login · API Error: 403 Attention Required! | Cloudflare";
		expect(
			cause(buildRow(), buildJob({ detail: null, needs: null }), [
				buildApiErrorRow("authentication_failed", page),
			]),
		).toEqual(transient);
		expect(
			cause(
				buildRow(),
				buildJob({ detail: page, needs: "login required — run /login" }),
			),
		).toEqual(transient);
		expect(
			cause(buildRow(), buildJob({ detail: null, needs: null }), [
				buildApiErrorRow(
					"authentication_failed",
					"API Error: 403 <html>\n<title>Attention Required! | Cloudflare</title>",
				),
			]),
		).toEqual(transient);
	});

	describe("a billing stop (#5479)", () => {
		const Billing =
			"Claude Code can't use your Claude subscription, usually because a payment is past due · Pay or renew at https://claude.ai/settings/billing (if you just paid, try again shortly), or use an Anthropic API key instead";
		const billing = { cause: "API_ERROR", sub: "transient", billing: true };

		it("reads the oauth_org_not_allowed row, the detail or the needs as transient, not auth", () => {
			expect(
				cause(buildRow(), buildJob({ detail: null, needs: null }), [
					buildApiErrorRow("oauth_org_not_allowed", Billing),
				]),
			).toEqual(billing);
			expect(cause(buildRow(), buildJob({ detail: Billing }))).toEqual(billing);
			expect(
				cause(
					buildRow(),
					buildJob({
						detail: null,
						needs: "can't use subscription — pay or renew",
					}),
				),
			).toEqual(billing);
		});

		it("leaves an organization's OAuth refusal auth", () => {
			const auth = { cause: "API_ERROR", sub: "auth" };
			expect(
				cause(buildRow(), buildJob({ detail: null, needs: null }), [
					buildApiErrorRow(
						"oauth_org_not_allowed",
						"Your organization has disabled OAuth for Claude Code",
					),
				]),
			).toEqual(auth);
			expect(
				cause(buildRow(), buildJob({ needs: "org disabled OAuth" })),
			).toEqual(auth);
		});

		it("reads a launch stopped before its first turn off the error row's version", () => {
			const first = {
				...buildApiErrorRow("oauth_org_not_allowed", Billing),
				version: "2.1.329",
			};
			expect(
				cause(
					buildRow(),
					buildJob({ detail: null, needs: null, cliVersion: undefined }),
					[first],
				),
			).toEqual(billing);
		});
	});

	it("reads transient off an API Error detail or a server_error row (rule 7)", () => {
		const transient = { cause: "API_ERROR", sub: "transient" };
		expect(
			cause(buildRow(), buildJob({ detail: "API Error: 529 Overloaded" })),
		).toEqual(transient);
		expect(
			cause(buildRow(), buildJob({ needs: "API unavailable — retry" })),
		).toEqual(transient);
		expect(
			cause(buildRow(), buildJob({ detail: null, needs: null }), [
				buildApiErrorRow(
					"server_error",
					"API Error: 500 Internal server error",
				),
			]),
		).toEqual(transient);
	});

	it("reads the retry watchdog's run-out, a connection error after its retries, as transient (#4815)", () => {
		const transient = { cause: "API_ERROR", sub: "transient" };
		expect(
			cause(
				buildRow(),
				buildJob({
					detail: "API Error: Connection error.",
					needs: "API unavailable — retry",
				}),
			),
		).toEqual(transient);
		expect(
			cause(buildRow(), buildJob({ detail: null, needs: null }), [
				buildApiErrorRow("unknown", "API Error: Connection error."),
			]),
		).toEqual(transient);
	});

	it("reads invalid_request off its needs or error (rule 7)", () => {
		const invalid = { cause: "API_ERROR", sub: "invalid_request" };
		expect(
			cause(
				buildRow(),
				buildJob({ needs: "request too large — /compact or trim" }),
			),
		).toEqual(invalid);
		expect(
			cause(buildRow(), buildJob({ detail: null, needs: null }), [
				buildApiErrorRow(
					"invalid_request",
					"API Error: this message was flagged by the safeguards",
				),
			]),
		).toEqual(invalid);
	});
});

describe("another dialog (rule 8)", () => {
	it("reads dialog open", () => {
		expect(
			cause(
				buildRow({ status: "waiting", waitingFor: "dialog open" }),
				buildJob({ tempo: "idle" }),
			),
		).toEqual({ cause: "OTHER_DIALOG" });
	});

	it("reads a parked row off the job record's dialog needs (#3252)", () => {
		const parked = buildRow({ status: undefined, pid: undefined });
		for (const needs of [
			"acknowledge the classifier billing notice (Enter continues in auto mode)",
			"choose: run ultraplan in the cloud",
			"choose: make auto mode the default permission mode",
			"choose: retry on fallback model or edit prompt",
			"review: managed settings change",
		])
			expect(cause(parked, buildJob({ needs, cliVersion: "2.1.311" }))).toEqual(
				{
					cause: "OTHER_DIALOG",
				},
			);
	});

	it("reads a startup-dialog park UNKNOWN before its first turn and OTHER_DIALOG after (#3252)", () => {
		const parked = {
			id: "85411fa1",
			cwd: "/home/lucmo/workflow-core",
			kind: "background",
			startedAt: 1_793_106_348_817,
			sessionId: "85411fa1-9e11-49f3-b91d-043f8abf5490",
			name: "Probe 3252 config dialog",
			state: "blocked",
		};
		const wedged = {
			state: "working",
			detail: "stuck on a startup dialog",
			tempo: "blocked",
			needs: "open this session to continue setup",
		};
		expect(cause(parked, wedged, null)).toEqual({
			cause: "UNKNOWN",
			why: "no transcript",
		});
		expect(cause(parked, wedged, [])).toEqual({
			cause: "UNKNOWN",
			why: "cliVersion undefined is below 2.1.293",
		});
		expect(
			cause(parked, buildJob({ ...wedged, cliVersion: "2.1.311" }), tail),
		).toEqual({ cause: "OTHER_DIALOG" });
	});
});

describe("a question in the model's words (rule 9)", () => {
	it("reads a blocked tempo no other rule claims, as job 926a9e02 ended", () => {
		expect(cause(buildRow(), buildJob())).toEqual({ cause: "QUESTION" });
	});
});

describe("anything it cannot read is UNKNOWN (rules 0 and 10)", () => {
	const unknown = (r: unknown, j: unknown, t: unknown = tail) =>
		cause(r, j, t).cause;

	it("reads UNKNOWN where a record would not read", () => {
		expect(unknown(null, buildJob())).toBe("UNKNOWN");
		expect(unknown(buildRow(), null)).toBe("UNKNOWN");
		expect(unknown(buildRow(), buildJob(), null)).toBe("UNKNOWN");
		expect(unknown(buildRow(), buildJob(), ["not a row"])).toBe("UNKNOWN");
	});

	it("reads a 2.1.310 parked row, which carries state and no status", () => {
		const parked = {
			id: "ddc2263e",
			cwd: "/home/lucmo/workflow-core",
			kind: "background",
			startedAt: 1_792_965_553_016,
			sessionId: "ddc2263e-6b9d-4b5d-a664-e43043a0f2f1",
			state: "blocked",
		};
		const asked = buildJob({
			detail:
				"whether to reset the shared `main` onto `landing` — waits on you: #3031",
			needs:
				"whether to reset the shared `main` onto `landing` — waits on you: #3031",
			cliVersion: "2.1.310",
		});
		expect(cause(parked, asked, [])).toEqual({ cause: "QUESTION" });
		expect(
			cause(parked, buildJob({ cliVersion: "2.1.310" }), [
				...tail,
				buildToolUse("Edit"),
			]),
		).toEqual({
			cause: "PERMISSION",
		});
	});

	it("reads UNKNOWN on a row with neither status nor state, or no state (#3200)", () => {
		const { status: _, state: __, ...bare } = buildRow();
		expect(cause(bare, buildJob())).toEqual({
			cause: "UNKNOWN",
			why: "row carries neither status nor state",
		});
		expect(cause({ ...bare, status: "idle" }, buildJob())).toEqual({
			cause: "UNKNOWN",
			why: "row state is not a string",
		});
	});

	it("reads UNKNOWN on a field of an unexpected type", () => {
		expect(unknown(buildRow({ status: 1 }), buildJob())).toBe("UNKNOWN");
		expect(unknown(buildRow({ state: 1 }), buildJob())).toBe("UNKNOWN");
		expect(unknown(buildRow({ waitingFor: ["x"] }), buildJob())).toBe(
			"UNKNOWN",
		);
		expect(unknown(buildRow(), buildJob({ tempo: undefined }))).toBe("UNKNOWN");
		expect(unknown(buildRow(), buildJob({ needs: { text: "x" } }))).toBe(
			"UNKNOWN",
		);
		expect(unknown(buildRow(), buildJob({ block: "questions" }))).toBe(
			"UNKNOWN",
		);
		expect(unknown(buildRow(), buildJob({ inFlight: { tasks: "0" } }))).toBe(
			"UNKNOWN",
		);
	});

	it("reads UNKNOWN on a CLI older than 2.1.293, or none", () => {
		expect(unknown(buildRow(), buildJob({ cliVersion: "2.1.292" }))).toBe(
			"UNKNOWN",
		);
		expect(unknown(buildRow(), buildJob({ cliVersion: undefined }))).toBe(
			"UNKNOWN",
		);
		expect(cause(buildRow(), buildJob({ cliVersion: "2.1.293" })).cause).toBe(
			"QUESTION",
		);
		expect(cause(buildRow(), buildJob({ cliVersion: "2.2.0" })).cause).toBe(
			"QUESTION",
		);
	});

	it("reads UNKNOWN where no rule matches, and says why", () => {
		expect(cause(buildRow(), buildJob({ tempo: "idle" }))).toEqual({
			cause: "UNKNOWN",
			why: "no rule matched",
		});
	});
});

describe("a session its host restarted that never takes a turn (#2659, #2978)", () => {
	const working = { state: "working", tempo: "idle" };
	const buildShellStopped = (timestamp: string) => ({
		type: "user",
		isSidechain: false,
		timestamp,
		origin: { kind: "task-notification" },
		queueTranscriptOnly: true,
		message: {
			role: "user",
			content:
				"<task-notification>\n<task-id>b5m5pjbd0</task-id>\n<status>stopped</status>\n<summary>Background shell command didn't finish before the previous session ended</summary>\n</task-notification>",
		},
	});
	const buildRestarted = (timestamp: string) => ({
		type: "user",
		isSidechain: false,
		isMeta: true,
		timestamp,
		message: {
			role: "user",
			content: [
				{
					type: "text",
					text: "Continue from where you left off. Note: this session was automatically restarted after its process exited unexpectedly; the user has not sent a new message since the restart.",
				},
			],
		},
	});
	const buildDelivery = (timestamp: string) => ({
		type: "user",
		isSidechain: false,
		isMeta: true,
		timestamp,
		origin: { kind: "plugin", name: "wfc-delivery" },
		message: {
			role: "user",
			content: [{ type: "text", text: "Delivered by the wfc-delivery mod…" }],
		},
	});
	const buildToolCall = (timestamp: string) => ({
		type: "assistant",
		isSidechain: false,
		timestamp,
		message: { content: [{ type: "tool_use", id: "toolu_1", name: "Bash" }] },
	});
	const buildBatchResult = (timestamp: string) => ({
		type: "user",
		isSidechain: false,
		timestamp,
		message: {
			role: "user",
			content: [{ type: "tool_result", tool_use_id: "toolu_1" }],
		},
	});
	const buildNotified = (timestamp: string) => ({
		type: "user",
		isSidechain: false,
		timestamp,
		origin: { kind: "task-notification" },
		message: {
			role: "user",
			content:
				"<task-notification>\n<status>completed</status>\n</task-notification>",
		},
	});
	const buildAssistant = (timestamp: string) => ({
		type: "assistant",
		isSidechain: false,
		timestamp,
		message: { content: [{ type: "text", text: "Done." }] },
	});
	const buildApiRequest = (timestamp: string) => ({
		type: "api-request",
		timestamp,
		querySource: "repl_main_thread:outputStyle:custom",
	});
	const turnEnded = {
		type: "system",
		subtype: "turn_duration",
		isSidechain: false,
	};
	const buildAttachment = (timestamp: string) => ({
		type: "attachment",
		isSidechain: false,
		timestamp,
	});
	const costState = { type: "cost-state", totalCostUSD: 1 };

	it("reads Implement 2636's tail from its stopped-shell notification's own time", () => {
		const rows = [
			buildApiRequest("2026-10-23T07:22:20.813Z"),
			buildAssistant("2026-10-23T07:22:23.674Z"),
			turnEnded,
			{ type: "queue-operation", timestamp: "2026-10-23T07:29:11.693Z" },
			buildShellStopped("2026-10-23T07:29:15.875Z"),
			buildAttachment("2026-10-23T07:29:15.644Z"),
			buildAttachment("2026-10-23T07:29:17.767Z"),
			costState,
			{ type: "last-prompt" },
			costState,
		];
		expect(resumedIdleSince({ job: working, rows })).toBe(
			Date.parse("2026-10-23T07:29:15.875Z"),
		);
	});

	it("reads Implement 2634's tail from its stopped-shell notification", () => {
		const rows = [
			buildApiRequest("2026-10-23T07:16:16.034Z"),
			buildAssistant("2026-10-23T07:16:19.673Z"),
			{ type: "system", subtype: "away_summary", isSidechain: false },
			costState,
			{ type: "queue-operation", timestamp: "2026-10-23T07:53:18.306Z" },
			buildShellStopped("2026-10-23T07:53:18.810Z"),
			{ type: "last-prompt" },
			costState,
		];
		expect(resumedIdleSince({ job: working, rows })).toBe(
			Date.parse("2026-10-23T07:53:18.810Z"),
		);
	});

	it("reads a harness API retry, an api-request every ~20 s after a restart, as no idle", () => {
		const rows = [
			buildAssistant("2026-10-16T04:54:08.770Z"),
			buildRestarted("2026-10-16T04:55:30.557Z"),
			buildApiRequest("2026-10-16T04:55:30.715Z"),
			buildApiRequest("2026-10-16T04:55:50.794Z"),
			buildApiRequest("2026-10-16T04:56:11.472Z"),
		];
		expect(resumedIdleSince({ job: working, rows })).toBeNull();
	});

	it("reads a restart mid-turn from its meta row, a later delivery row not moving it", () => {
		const rows = [
			buildApiRequest("2026-10-23T07:20:00.000Z"),
			buildToolCall("2026-10-23T07:20:03.000Z"),
			buildRestarted("2026-10-23T07:29:28.178Z"),
			buildDelivery("2026-10-23T07:31:00.000Z"),
		];
		expect(resumedIdleSince({ job: working, rows })).toBe(
			Date.parse("2026-10-23T07:29:28.178Z"),
		);
	});

	it.each([
		[
			"A, a delivery row mid tool call",
			[
				buildToolCall("2026-10-25T09:56:00Z"),
				buildDelivery("2026-10-25T09:56:53Z"),
			],
		],
		[
			"B, a delivery row after a turn end",
			[
				buildAssistant("2026-10-25T12:20:00Z"),
				turnEnded,
				buildDelivery("2026-10-25T12:21:04Z"),
			],
		],
		[
			"C, a delivery row before a spare's first prompt",
			[buildDelivery("2026-10-25T12:21:04Z")],
		],
		[
			"D, one tool result of a parallel batch",
			[
				buildToolCall("2026-10-25T11:31:00Z"),
				buildBatchResult("2026-10-25T11:32:10Z"),
			],
		],
		[
			"E, a stale task notification after a turn end",
			[
				buildAssistant("2026-10-25T13:49:40Z"),
				turnEnded,
				buildNotified("2026-10-25T13:49:48Z"),
			],
		],
	])("reads class %s as no idle (#2976 F3)", (_, rows) => {
		expect(resumedIdleSince({ job: working, rows })).toBeNull();
	});

	it("ages a second restart with no turn between from its own row", () => {
		const rows = [
			buildApiRequest("2026-10-23T07:00:00Z"),
			buildRestarted("2026-10-23T07:10:00Z"),
			buildShellStopped("2026-10-23T07:30:00Z"),
		];
		expect(resumedIdleSince({ job: working, rows })).toBe(
			Date.parse("2026-10-23T07:30:00Z"),
		);
	});

	it("reads a restart row a turn has followed as no idle", () => {
		for (const turn of [buildApiRequest, buildAssistant])
			expect(
				resumedIdleSince({
					job: working,
					rows: [
						buildRestarted("2026-10-23T07:00:00Z"),
						buildDelivery("2026-10-23T07:04:00Z"),
						turn("2026-10-23T07:05:00Z"),
					],
				}),
			).toBeNull();
	});

	it("reads a stopped notification of another kind as no restart", () => {
		const other = buildShellStopped("2026-10-23T07:29:15.875Z");
		other.message.content =
			"<task-notification>\n<status>stopped</status>\n</task-notification>";
		expect(resumedIdleSince({ job: working, rows: [other] })).toBeNull();
	});

	it("reads a job not working as null, no resumed-idle reading", () => {
		expect(
			resumedIdleSince({
				job: { ...working, state: "blocked" },
				rows: [buildShellStopped("2026-10-23T07:29:15.875Z")],
			}),
		).toBeNull();
	});

	it("reads a record that will not read as unread, not as a turn taken (#2847)", () => {
		const rows = [buildShellStopped("2026-10-23T07:29:15.875Z")];
		for (const record of [null, "working", { ...working, state: undefined }])
			expect(resumedIdleSince({ job: record, rows })).toBe("unread");
		for (const unreadRows of [null, [], [costState]])
			expect(resumedIdleSince({ job: working, rows: unreadRows })).toBe(
				"unread",
			);
		for (const timestamp of ["not a time", undefined])
			expect(
				resumedIdleSince({
					job: working,
					rows: [{ ...buildShellStopped("x"), timestamp }],
				}),
			).toBe("unread");
	});
});

describe("hasRepliedSince (#3792)", () => {
	const At = Date.parse("2026-10-18T12:00:00Z");
	const after = "2026-10-18T12:00:01Z";
	const buildReply = (timestamp: string, model = "claude-opus-5-5") => ({
		type: "assistant",
		timestamp,
		message: { model },
	});

	it("reads a model's reply after the resume as work", () => {
		expect(hasRepliedSince([buildReply(after)], At)).toBe(true);
	});

	it.each([
		["a reply from before the resume", [buildReply("2026-10-18T11:59:59Z")]],
		["the harness's synthetic limit row", [buildReply(after, "<synthetic>")]],
		[
			"a request that drew no reply",
			[{ type: "api-request", timestamp: after }],
		],
		["a reply with no timestamp", [{ type: "assistant", message: {} }]],
		["no rows", []],
	])("reads %s as none", (_, rows) => {
		expect(hasRepliedSince(rows, At)).toBe(false);
	});

	it("reads an unread transcript as null, not as no work", () => {
		expect(hasRepliedSince(null, At)).toBeNull();
	});
});

describe("hasEndedUnblocked (#3940)", () => {
	const Parked = Date.parse("2026-11-02T00:00:00Z");
	const After = "2026-11-02T00:10:00Z";
	const buildTextReply = (
		text: string,
		{ model = "claude-opus-5-5", timestamp = After } = {},
	) => ({
		type: "assistant",
		timestamp,
		message: { model, content: [{ type: "text", text }] },
	});
	const ended = (...rows: unknown[]) => hasEndedUnblocked(rows, Parked);

	it("reads a reply ending `result:` after the park as unblocked", () => {
		expect(ended(buildTextReply("Done.\n\nresult: closed #5"))).toBe(true);
	});

	it("reads the question the park stopped, from before it, as blocked", () => {
		expect(
			ended(
				buildTextReply("Which key?", { timestamp: "2026-11-01T23:00:00Z" }),
			),
		).toBe(false);
	});

	it("reads a later `needs input:` as parked again, a quoted `result:` above it or not", () => {
		expect(
			ended(buildTextReply("result: done\n\nneeds input: which? — #5")),
		).toBe(false);
	});

	it("reads a pending tool call as blocked on a prompt", () => {
		expect(
			ended({ ...buildToolUse("AskUserQuestion"), timestamp: After }),
		).toBe(false);
	});

	it("reads the harness's own error row as no reply", () => {
		expect(
			ended(buildTextReply("You've hit your limit", { model: "<synthetic>" })),
		).toBe(false);
	});

	it("reads his trailing prompt or a tool result as a turn never answered", () => {
		const typed = {
			type: "user",
			timestamp: After,
			message: { content: "yes" },
		};
		expect(ended(buildTextReply("result: done"), typed)).toBe(false);
		expect(ended(buildTextReply("result: done"), toolResult)).toBe(false);
	});

	it("looks past a mod's delivery after the final reply, and a loop prompt", () => {
		for (const content of [
			"Delivered by the wfc-delivery mod: a report",
			API_PROMPT,
		])
			expect(
				ended(buildTextReply("result: done"), {
					type: "user",
					timestamp: After,
					message: { content },
				}),
			).toBe(true);
	});

	it("reads a transcript with no turn as blocked", () => {
		expect(ended({ type: "system" })).toBe(false);
	});
});

describe("the prompts a session took after its API-error stop (#4815)", () => {
	const at = (min: number) =>
		new Date(Date.UTC(2026, 10, 8, 12, min)).toISOString();
	const buildStop = (min: number) => ({
		...buildApiErrorRow("unknown", "API Error: Connection error."),
		timestamp: at(min),
	});
	const buildTyped = (min: number, text: string) => ({
		type: "user",
		isSidechain: false,
		timestamp: at(min),
		message: { content: text },
	});

	it("reads each prompt after the newest stop, a tool result and an earlier prompt aside", () => {
		const rows = [
			buildTyped(0, "fix it"),
			buildStop(1),
			buildTyped(2, "go on"),
			buildStop(3),
			{ ...toolResult, timestamp: at(4) },
		];
		expect(hasTurnSinceApiStop(rows, null)).toBe(false);
		expect(hasFounderTypedSinceApiStop(rows)).toBe(false);
		const resumed = [...rows, buildTyped(5, "resume")];
		expect(hasTurnSinceApiStop(resumed, null)).toBe(true);
		expect(hasFounderTypedSinceApiStop(resumed)).toBe(true);
	});

	it("reads no founder typing unread or with no stop", () => {
		expect(hasFounderTypedSinceApiStop(null)).toBeNull();
		expect(hasFounderTypedSinceApiStop([buildTyped(0, "hi")])).toBeNull();
	});

	it("counts the founder's typing, never the loop's, a script's or the harness's", () => {
		expect(
			hasFounderTypedSinceApiStop([buildStop(1), buildTyped(2, "resume")]),
		).toBe(true);
		expect(
			hasFounderTypedSinceApiStop([
				buildStop(1),
				buildTyped(2, API_PROMPT),
				buildTyped(3, "<task-notification>done</task-notification>"),
				buildTyped(4, scriptPrompt("resume")),
			]),
		).toBe(false);
		expect(
			hasFounderTypedSinceApiStop([buildTyped(2, "resume"), buildStop(3)]),
		).toBe(false);
	});
	it("reads a turn after the stop off the transcript or the job's timeline, before it never", () => {
		const buildWorking = (min: number) => ({ at: at(min), state: "working" });
		expect(
			hasTurnSinceApiStop([buildStop(1), buildTyped(2, "go on")], null),
		).toBe(true);
		expect(
			hasTurnSinceApiStop([buildStop(1)], [buildWorking(0), buildWorking(2)]),
		).toBe(true);
		expect(
			hasTurnSinceApiStop(
				[buildStop(1)],
				[buildWorking(0), { at: at(2), state: "blocked" }],
			),
		).toBe(false);
		expect(hasTurnSinceApiStop([buildStop(1)], null)).toBe(false);
	});

	it("reads the timeline alone where the transcript shows no stop: resumed, not resumed, unknown (#4873)", () => {
		const buildMark = (min: number, state: string) => ({ at: at(min), state });
		const since = Date.parse(at(1));
		for (const rows of [null, [buildTyped(0, "hi")]]) {
			expect(hasTurnSinceApiStop(rows, [buildMark(2, "working")], since)).toBe(
				true,
			);
			expect(hasTurnSinceApiStop(rows, [buildMark(0, "working")], since)).toBe(
				false,
			);
			expect(hasTurnSinceApiStop(rows, [], since)).toBe(false);
			expect(
				hasTurnSinceApiStop(
					rows,
					[buildMark(2, "working"), buildMark(3, "blocked")],
					since,
				),
			).toBe(false);
			expect(
				hasTurnSinceApiStop(
					rows,
					[
						buildMark(2, "working"),
						buildMark(3, "blocked"),
						buildMark(4, "working"),
					],
					since,
				),
			).toBe(true);
			expect(hasTurnSinceApiStop(rows, null, since)).toBeNull();
			expect(hasTurnSinceApiStop(rows, [buildMark(2, "working")])).toBeNull();
		}
	});

	it("reads an active job resumed whatever its transcript shows, else the turn reading from the loop's anchor", () => {
		const worked = [{ at: at(2), state: "working" }];
		const read = { rows: null, timeline: worked, since: Date.parse(at(1)) };
		expect(
			isResumedSinceApiStop(
				{ tempo: "active" },
				{ rows: null, timeline: null },
			),
		).toBe(true);
		expect(isResumedSinceApiStop({ tempo: "blocked" }, read)).toBe(true);
		expect(isResumedSinceApiStop(null, { ...read, timeline: [] })).toBe(false);
		expect(isResumedSinceApiStop(null, { ...read, timeline: null })).toBeNull();
	});
});
