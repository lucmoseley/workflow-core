import path from "node:path";
import { readText } from "./file-read.js";
import { parseJsonl } from "./jsonl.js";
import { subagentDirOf } from "./transcript.js";

const NOTIFICATION = /^\s*<task-notification>[\s\S]*<\/task-notification>\s*$/;
const TASK_ID = /<task-id>([^<]+)<\/task-id>/;
const RESUME_HOOK = "SessionStart:resume";
const HANDBACK = "SubagentHandback";

export type LostNotification =
	| { notification: string; taskId: null }
	| { notification: string; taskId: string; report: string | null };

interface LostRead {
	lost: LostNotification[];
	unread: string[];
}

type Block = { name?: unknown; input?: { message?: unknown } } | null;

function applyQueued(queue: string[], row: Record<string, unknown>): void {
	const content = typeof row.content === "string" ? row.content : "";
	if (row.operation === "enqueue") queue.push(content);
	else if (row.operation === "dequeue") queue.shift();
	else if (row.operation === "remove") {
		const at = queue.indexOf(content);
		const taken = at === -1 && content ? queue.indexOf("") : at;
		if (taken !== -1) queue.splice(taken, 1);
	}
}

const resumeHookOf = (row: Record<string, unknown>): unknown => {
	const hook = (row.attachment ?? {}) as {
		hookName?: unknown;
		toolUseID?: unknown;
	};
	return hook.hookName === RESUME_HOOK ? hook.toolUseID : undefined;
};

// workflow-core#7441
function undeliveredIn(rows: Record<string, unknown>[]): string[] {
	let queue: string[] = [];
	let resumeHook: unknown;
	for (const row of rows) {
		const hook = resumeHookOf(row);
		if (hook !== undefined && hook !== resumeHook) {
			resumeHook = hook;
			queue = [];
		}
		if (row.type === "queue-operation") applyQueued(queue, row);
	}
	return queue.filter((c) => NOTIFICATION.test(c));
}

function lastHandback(text: string): string | null {
	let report: string | null = null;
	for (const row of parseJsonl(text).rows) {
		const content = (row.message as { content?: unknown } | undefined)?.content;
		if (!Array.isArray(content)) continue;
		for (const block of content as Block[]) {
			const message = block?.name === HANDBACK ? block.input?.message : null;
			if (typeof message === "string") report = message;
		}
	}
	return report;
}

function readHandback(
	file: string,
	taskId: string,
	unread: string[],
): string | null {
	const log = path.join(subagentDirOf(file), `agent-${taskId}.jsonl`);
	const got = readText(log);
	if (got.state === "read") return lastHandback(got.data);
	if (got.state === "unreadable")
		unread.push(`its agent log ${log}: ${got.message}`);
	return null;
}

// workflow-core#7441
export function readLostNotifications(file: string): LostRead {
	const got = readText(file);
	if (got.state !== "read")
		return {
			lost: [],
			unread: [
				`its transcript ${file}: ${got.state === "absent" ? "absent" : got.message}`,
			],
		};
	const unread: string[] = [];
	const lost = undeliveredIn(parseJsonl(got.data).rows).map(
		(raw): LostNotification => {
			const notification = raw.trim();
			const taskId = TASK_ID.exec(notification)?.[1];
			return taskId === undefined
				? { notification, taskId: null }
				: {
						notification,
						taskId,
						report: readHandback(file, taskId, unread),
					};
		},
	);
	return { lost, unread };
}

const quoteLost = (l: LostNotification) =>
	l.taskId === null || l.report === null
		? l.notification
		: `${l.notification}\nIts hand-back, which never reached you either:\n<agent-message from="${l.taskId}">\n${l.report}\n</agent-message>`;

export function buildLostNote(lost: LostNotification[]): string {
	if (lost.length === 0) return "";
	const [what, them] =
		lost.length === 1
			? ["this task notification", "it"]
			: ["these task notifications", "them"];
	return [
		`Before you were stopped, the harness queued ${what} and never delivered ${them}:`,
		...lost.map(quoteLost),
		"The harness may now report the same task as `stopped` or say it restarted the agent. Trust the result quoted here: stop a restarted agent with TaskStop rather than wait for it again.",
	].join("\n\n");
}
