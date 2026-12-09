// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildLostNote, readLostNotifications } from "./lost-notifications.mts";

const SESSION = "2898768c-7e3e-414d-9b92-381619314761";
const AGENT = "a67bac2ec51a4f06a";
const SHELL = "bbccmivei";
const REPORT = "## Spec review of f86cfb111 (#6714)\n\nBoth claims hold.";

let dir: string;
let file: string;

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "lost-notifications-"));
	file = path.join(dir, `${SESSION}.jsonl`);
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const notice = (id: string, status: string, extra = "") =>
	`<task-notification>\n<task-id>${id}</task-id>\n<status>${status}</status>${extra}\n</task-notification>`;
const AGENT_DONE = notice(
	AGENT,
	"completed",
	`\n<summary>Agent "Spec review of f86cfb111" finished</summary>\n<result>This agent's report was delivered to you as a message from "${AGENT}" (its SubagentHandback call). Read it there; it is not repeated here.\n</result>`,
);
const SHELL_DONE = notice(
	SHELL,
	"completed",
	'\n<summary>Background command "Wait for the spec review agent" completed (exit code 0)</summary>',
);

const buildQueued = (operation: string, content?: string) => ({
	type: "queue-operation",
	operation,
	timestamp: "2026-12-06T09:24:32.115Z",
	sessionId: SESSION,
	...(content === undefined ? {} : { content }),
});
const handBack = `<agent-message from="${AGENT}">\n[Subagent hand-back] ${REPORT}`;
const buildResumeHook = (toolUseID: string) => ({
	type: "attachment",
	attachment: {
		type: "hook_success",
		hookName: "SessionStart:resume",
		toolUseID,
		hookEvent: "SessionStart",
	},
});

const write = (...rows: object[]) =>
	fs.writeFileSync(file, rows.map((r) => `${JSON.stringify(r)}\n`).join(""));

function writeHandback(report: string) {
	const sub = path.join(dir, SESSION, "subagents");
	fs.mkdirSync(sub, { recursive: true });
	const buildCall = (message: string) => ({
		isSidechain: true,
		agentId: AGENT,
		message: {
			role: "assistant",
			content: [
				{ type: "tool_use", name: "SubagentHandback", input: { message } },
			],
		},
	});
	fs.writeFileSync(
		path.join(sub, `agent-${AGENT}.jsonl`),
		[buildCall("a draft"), buildCall(report)]
			.map((r) => JSON.stringify(r))
			.join("\n"),
	);
}

const STOPPED_LIKE_2898768C = [
	buildQueued("enqueue"),
	buildQueued("enqueue", notice("a8406eccc4f75346a", "completed")),
	buildQueued("remove", '<agent-message from="a8406eccc4f75346a">\nearlier'),
	buildQueued("remove", notice("a8406eccc4f75346a", "completed")),
	buildQueued("enqueue"),
	buildQueued("enqueue", AGENT_DONE),
	buildQueued("enqueue", SHELL_DONE),
	{ type: "cost-state", sessionId: SESSION },
	{ type: "last-prompt", lastPrompt: "/implement 6714", sessionId: SESSION },
];

describe("readLostNotifications (#7441)", () => {
	it("gets back both notifications job 2898768c queued and never delivered before its stop, with the agent's last hand-back", () => {
		write(...STOPPED_LIKE_2898768C);
		writeHandback(REPORT);
		expect(readLostNotifications(file).lost).toEqual([
			{ notification: AGENT_DONE, taskId: AGENT, report: REPORT },
			{ notification: SHELL_DONE, taskId: SHELL, report: null },
		]);
	});

	it("gets none back where each enqueue has its remove", () => {
		write(
			buildQueued("enqueue"),
			buildQueued("enqueue", AGENT_DONE),
			buildQueued("enqueue", SHELL_DONE),
			buildQueued("remove", handBack),
			buildQueued("remove", AGENT_DONE),
			buildQueued("remove", SHELL_DONE),
		);
		expect(readLostNotifications(file).lost).toEqual([]);
	});

	it("reads a dequeue as delivering the queue's head", () => {
		write(
			buildQueued("enqueue", AGENT_DONE),
			buildQueued("enqueue", SHELL_DONE),
			buildQueued("dequeue"),
		);
		expect(readLostNotifications(file).lost.map((l) => l.taskId)).toEqual([
			SHELL,
		]);
	});

	it("reads only the last process: a resume starts an empty queue, however many hooks it runs", () => {
		write(
			...STOPPED_LIKE_2898768C,
			buildQueued("enqueue", notice(SHELL, "stopped")),
			buildQueued("dequeue"),
			buildResumeHook("t1"),
			buildQueued("enqueue", notice("bs02cdwq3", "completed")),
			buildResumeHook("t1"),
		);
		expect(readLostNotifications(file).lost.map((l) => l.taskId)).toEqual([
			"bs02cdwq3",
		]);
	});

	it("keeps no queued message that is not a task notification", () => {
		write(buildQueued("enqueue"), buildQueued("enqueue", "a typed prompt"));
		expect(readLostNotifications(file).lost).toEqual([]);
	});

	it("gives none, and throws nothing, for a missing transcript", () => {
		const absent = path.join(dir, "absent.jsonl");
		expect(readLostNotifications(absent)).toEqual({
			lost: [],
			unread: [`its transcript ${absent}: absent`],
		});
	});

	it("gives none, and throws nothing, for a transcript that is a directory", () => {
		fs.mkdirSync(file);
		expect(readLostNotifications(file).lost).toEqual([]);
	});

	it("keeps every lost notification where one agent's log will not read, naming that log", () => {
		write(...STOPPED_LIKE_2898768C);
		const log = path.join(dir, SESSION, "subagents", `agent-${AGENT}.jsonl`);
		fs.mkdirSync(log, { recursive: true });
		const read = readLostNotifications(file);
		expect(read.lost.map((l) => l.taskId)).toEqual([AGENT, SHELL]);
		expect(read.lost[0]).toMatchObject({ report: null });
		expect(read.unread).toEqual([
			expect.stringMatching(new RegExp(`^its agent log ${log}: EISDIR`)),
		]);
	});

	it("skips a malformed line and reads the rest", () => {
		fs.writeFileSync(
			file,
			`{not json\n${JSON.stringify(buildQueued("enqueue", SHELL_DONE))}\n`,
		);
		expect(readLostNotifications(file).lost.map((l) => l.taskId)).toEqual([
			SHELL,
		]);
	});
});

describe("buildLostNote (#7441)", () => {
	it("is empty where nothing was lost", () => {
		expect(buildLostNote([])).toBe("");
	});

	it("quotes each lost notification as it was, the hand-back beside it, and says to trust it over a restart", () => {
		const note = buildLostNote([
			{ notification: AGENT_DONE, taskId: AGENT, report: REPORT },
			{ notification: SHELL_DONE, taskId: SHELL, report: null },
		]);
		expect(note).toContain(`${AGENT_DONE}\n`);
		expect(note).toContain(
			`<agent-message from="${AGENT}">\n${REPORT}\n</agent-message>`,
		);
		expect(note).toContain(SHELL_DONE);
		expect(note).toContain("never delivered them");
		expect(note).toContain("`stopped`");
		expect(note).toContain("TaskStop");
	});
});
