// @vitest-environment node

import {
	mkdirSync,
	mkdtempSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const { readSubagentLogState } = createRequire(__filename)(
	"./subagent-log-state.js",
);

let dir: string;
let log: string;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "subagent-log-state-"));
	log = join(dir, "agent-a1.jsonl");
});

afterEach(() => {
	rmSync(dir, { recursive: true, force: true });
});

const buildAssistant = (content: unknown[], stopReason: string | null) => ({
	type: "assistant",
	message: { role: "assistant", content, stop_reason: stopReason },
});
const buildUser = (content: unknown) => ({
	type: "user",
	message: { role: "user", content },
});
const toolUse = { type: "tool_use", id: "t1", name: "Bash", input: {} };
const toolResult = { type: "tool_result", tool_use_id: "t1", content: "ok" };
const attachment = { type: "attachment", attachment: { type: "x" } };

const writeLog = (...rows: unknown[]) =>
	writeFileSync(
		log,
		rows
			.map((r) => (typeof r === "string" ? r : `${JSON.stringify(r)}\n`))
			.join(""),
	);

describe("a call in flight", () => {
	it.each([
		["a tool call with no result yet", [buildAssistant([toolUse], "tool_use")]],
		[
			"the thinking block of a tool-calling turn",
			[buildAssistant([{ type: "thinking", thinking: "" }], "tool_use")],
		],
		[
			"a tool result the model has not answered",
			[buildAssistant([toolUse], "tool_use"), buildUser([toolResult])],
		],
		["the prompt, before any reply", [buildUser("do the work")]],
		[
			"a tool call followed by a torn line mid-append",
			[buildAssistant([toolUse], "tool_use"), '{"type":"user","mess'],
		],
		[
			"an API request with no reply",
			[buildUser([toolResult]), { type: "api-request" }],
		],
		[
			"a tool result followed only by non-turn records",
			[buildUser([toolResult]), attachment, { type: "api-request-blob" }],
		],
	])("reads %s as in flight", (_name, rows) => {
		writeLog(...rows);
		expect(readSubagentLogState(log)).toEqual({ state: "in-flight" });
	});
});

describe("an agent that stopped", () => {
	it("reads a turn ended with no tool call as stopped", () => {
		writeLog(
			buildUser([toolResult]),
			buildAssistant([{ type: "text", text: "done" }], "end_turn"),
		);
		expect(readSubagentLogState(log)).toEqual({ state: "stopped" });
	});

	it("reads an interrupted agent as stopped", () => {
		writeLog(
			buildAssistant([{ type: "thinking", thinking: "" }], "tool_use"),
			buildUser([{ type: "text", text: "[Request interrupted by user]" }]),
		);
		expect(readSubagentLogState(log)).toEqual({ state: "stopped" });
	});

	it("reads an agent its meta file marks finished as stopped, though its log ends on a tool result", () => {
		writeLog(buildAssistant([toolUse], "tool_use"), buildUser([toolResult]));
		writeFileSync(join(dir, "agent-a1.meta.json"), '{"finished":true}');
		expect(readSubagentLogState(log)).toEqual({ state: "stopped" });
	});

	const handback = {
		type: "tool_use",
		id: "h1",
		name: "SubagentHandback",
		input: { message: "report" },
	};
	const handbackResult = {
		type: "tool_result",
		tool_use_id: "h1",
		content: "Report delivered to your caller.",
	};

	it.each([
		["its SubagentHandback call", [buildAssistant([handback], "tool_use")]],
		[
			"the result of its SubagentHandback call",
			[buildAssistant([handback], "tool_use"), buildUser([handbackResult])],
		],
	])(
		"reads a log ending on %s as stopped, with no meta file (#5496)",
		(_name, rows) => {
			writeLog(buildUser([toolResult]), ...rows);
			expect(readSubagentLogState(log)).toEqual({ state: "stopped" });
		},
	);

	it("reads a later tool call's result as in flight, a handback before it notwithstanding", () => {
		writeLog(
			buildAssistant([handback], "tool_use"),
			buildUser([handbackResult]),
			buildAssistant([toolUse], "tool_use"),
			buildUser([toolResult]),
		);
		expect(readSubagentLogState(log).state).toBe("in-flight");
	});

	it("finds the meta file beside the log a launch result's symlink names", () => {
		writeLog(buildUser([toolResult]));
		writeFileSync(join(dir, "agent-a1.meta.json"), '{"finished":true}');
		mkdirSync(join(dir, "tasks"));
		const link = join(dir, "tasks", "a1.output");
		symlinkSync(log, link);
		expect(readSubagentLogState(link)).toEqual({ state: "stopped" });
	});

	it("ignores a meta file that is unfinished or malformed", () => {
		writeLog(buildUser([toolResult]));
		const meta = join(dir, "agent-a1.meta.json");
		writeFileSync(meta, '{"agentType":"x"}');
		expect(readSubagentLogState(log).state).toBe("in-flight");
		writeFileSync(meta, "{not json");
		expect(readSubagentLogState(log).state).toBe("in-flight");
	});
});

describe("an agent paused on background work of its own (#5554)", () => {
	const buildSidechain = (row: object) => ({ ...row, isSidechain: true });
	const bashCall = (id: string) =>
		buildSidechain(
			buildAssistant(
				[
					{
						type: "tool_use",
						id,
						name: "Bash",
						input: { command: "npm test", run_in_background: true },
					},
				],
				"tool_use",
			),
		);
	const launched = (id: string, handle: string) =>
		buildSidechain(
			buildUser([
				{
					type: "tool_result",
					tool_use_id: id,
					content: `Command running in background with ID: ${handle}. Output is being written to: x`,
				},
			]),
		);
	const notified = (id: string, handle: string) =>
		buildSidechain(
			buildUser(
				`<task-notification>\n<task-id>${handle}</task-id>\n<tool-use-id>${id}</tool-use-id>\n<status>completed</status>\n</task-notification>`,
			),
		);
	const turnEnd = buildSidechain(
		buildAssistant([{ type: "text", text: "waiting" }], "end_turn"),
	);
	const markFinished = () =>
		writeFileSync(join(dir, "agent-a1.meta.json"), '{"finished":true}');

	it("reads a turn ended on a background Bash call that has not notified as paused, its meta file marking it finished", () => {
		writeLog(bashCall("t1"), launched("t1", "b1"), turnEnd);
		markFinished();
		expect(readSubagentLogState(log)).toEqual({ state: "paused" });
	});

	it("reads it as stopped once that call notifies", () => {
		writeLog(
			bashCall("t1"),
			launched("t1", "b1"),
			notified("t1", "b1"),
			turnEnd,
		);
		markFinished();
		expect(readSubagentLogState(log)).toEqual({ state: "stopped" });
	});

	it("stays paused while one of two calls is live", () => {
		writeLog(
			bashCall("t1"),
			launched("t1", "b1"),
			bashCall("t2"),
			launched("t2", "b2"),
			notified("t1", "b1"),
			turnEnd,
		);
		expect(readSubagentLogState(log)).toEqual({ state: "paused" });
	});

	it("never takes a launch line a tool result only quotes for a child", () => {
		const read = buildSidechain(
			buildAssistant(
				[{ type: "tool_use", id: "r1", name: "Read", input: {} }],
				"tool_use",
			),
		);
		writeLog(read, launched("r1", "b1"), turnEnd);
		expect(readSubagentLogState(log)).toEqual({ state: "stopped" });
	});

	it("reads a handback as stopped, a live child notwithstanding", () => {
		writeLog(
			bashCall("t1"),
			launched("t1", "b1"),
			buildAssistant(
				[{ type: "tool_use", id: "h1", name: "SubagentHandback", input: {} }],
				"tool_use",
			),
		);
		expect(readSubagentLogState(log)).toEqual({ state: "stopped" });
	});

	it("reads the paused log afresh once it grows", () => {
		writeLog(bashCall("t1"), launched("t1", "b1"), turnEnd);
		expect(readSubagentLogState(log)).toEqual({ state: "paused" });
		writeLog(
			bashCall("t1"),
			launched("t1", "b1"),
			notified("t1", "b1"),
			turnEnd,
		);
		expect(readSubagentLogState(log)).toEqual({ state: "stopped" });
	});
});

describe("a log that will not read", () => {
	it("is unread where missing, saying so", () => {
		expect(readSubagentLogState(log)).toEqual({
			state: "unread",
			why: `${log} does not exist`,
		});
	});

	it("is unread where it holds no turn record", () => {
		writeFileSync(log, `not json\n${JSON.stringify(attachment)}\n`);
		expect(readSubagentLogState(log)).toEqual({
			state: "unread",
			why: `${log} holds no turn record`,
		});
	});

	it("is unread, never a throw, where the path is a directory", () => {
		expect(readSubagentLogState(dir)).toMatchObject({
			state: "unread",
			why: expect.stringContaining(`cannot read ${dir}`),
		});
	});
});
