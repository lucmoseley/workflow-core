import fs from "node:fs";
import path from "node:path";
import { sessionDirs } from "./arbiter-core.js";
import { caught } from "./caught.js";
import { now } from "./clock.js";
import { dataOrThrow, readHead, readTail } from "./file-read.js";
import { isObject } from "./json-shape.mts";
import { parseJsonlRow } from "./jsonl.js";
import { procRoot } from "./proc-root.mts";
import { readAncestorsOf } from "./proc-stat.js";
import { readArgv } from "./proc-table.js";
import { requiredGroup } from "./regex-group.mts";
import { sleepSync } from "./sleep-sync.mts";
import { findNewestTranscript, subagentDirOf } from "./transcript.js";

// guess, workflow-core#8553
const TAIL_BYTES = 4 * 1024 * 1024;
// guess, workflow-core#8553
const HEAD_BYTES = 256 * 1024;
// guess, workflow-core#8553
const RUNNING_AGE_MS = 60 * 60 * 1000;

// guess, workflow-core#8553
const FLUSH_MS = 3000;
// guess, workflow-core#8553
const POLL_MS = 250;

const AGENT_FILE = /^agent-(.+)\.jsonl$/;
const QUOTING = /[\s'"\\]/g;
const NOTIFIED = /<tool-use-id>([\w-]+)<\/tool-use-id>/g;

export const MAIN_READER = "";

type CommitReader = { agent: string; launchedIn: string } | { unknown: string };

const blocksOf = (row: Record<string, unknown>): Record<string, unknown>[] => {
	if (row.type !== "assistant" && row.type !== "user") return [];
	const content = isObject(row.message) ? row.message.content : null;
	return Array.isArray(content) ? content.filter(isObject) : [];
};

const isStillRunning = (row: Record<string, unknown>) =>
	isObject(row.toolUseResult) &&
	typeof row.toolUseResult.backgroundTaskId === "string";

const unquoted = (text: string) => text.replace(QUOTING, "");

const launchLinesOf = (command: string) => {
	const run = `eval${unquoted(command)}`;
	return [`${run}&&pwd`, `${run}</dev/null`];
};

function readCallerLines(): string[] {
	const proc = procRoot();
	return readAncestorsOf(process.pid).map((pid) =>
		unquoted((readArgv(pid, proc) ?? []).join(" ")),
	);
}

const isCallOf =
	(callers: readonly string[]) =>
	(b: Record<string, unknown>): boolean => {
		if (b.type !== "tool_use" || b.name !== "Bash" || !isObject(b.input))
			return false;
		const launched = launchLinesOf(String(b.input.command));
		return callers.some((c) => launched.some((l) => c.includes(l)));
	};

const endedIn = (line: string): string[] =>
	line.includes("<tool-use-id>")
		? [...line.matchAll(NOTIFIED)].map((m) => requiredGroup(m, 1, NOTIFIED))
		: [];

type IsCall = ReturnType<typeof isCallOf>;

function trackCalls(open: Set<unknown>, line: string, isCall: IsCall): void {
	for (const id of endedIn(line)) open.delete(id);
	const row = line.includes('"tool_use') ? parseJsonlRow(line) : null;
	if (!row) return;
	const blocks = blocksOf(row);
	for (const b of blocks.filter(isCall)) open.add(b.id);
	if (isStillRunning(row)) return;
	for (const b of blocks)
		if (b.type === "tool_result") open.delete(b.tool_use_id);
}

function isRunning(file: string, isCall: IsCall): boolean {
	const text = dataOrThrow(readTail(file, TAIL_BYTES))?.text ?? "";
	const open = new Set<unknown>();
	for (const line of text.split("\n")) trackCalls(open, line, isCall);
	return open.size > 0;
}

function readNames(dir: string): string[] {
	try {
		return fs.readdirSync(dir);
	} catch (e) {
		if (caught(e).code === "ENOENT") return [];
		throw e;
	}
}

function readAgentFiles(dir: string): { agent: string; file: string }[] {
	return readNames(dir).flatMap((name) => {
		const agent = AGENT_FILE.exec(name)?.[1];
		return agent ? [{ agent, file: path.join(dir, name) }] : [];
	});
}

function readLaunchDir(main: string): string | null {
	const head = dataOrThrow(readHead(main, HEAD_BYTES)) ?? "";
	for (const line of head.split("\n")) {
		const cwd = parseJsonlRow(line)?.cwd;
		if (typeof cwd === "string") return cwd;
	}
	return null;
}

const isRecent = (file: string) =>
	now() - fs.statSync(file).mtimeMs < RUNNING_AGE_MS;

function readRunning<T extends { file: string }>(
	readers: readonly T[],
	sleep: (ms: number) => void,
): T[] {
	const isCall = isCallOf(readCallerLines()); // ruling:R8553-2
	const read = () => readers.filter((r) => isRunning(r.file, isCall));
	let running = read();
	for (let left = FLUSH_MS; running.length === 0 && left > 0; left -= POLL_MS) {
		sleep(POLL_MS);
		running = read();
	}
	return running;
}

export function readCommitReader(
	session: string,
	{ sleep = sleepSync }: { sleep?: (ms: number) => void } = {},
): CommitReader {
	const main = findNewestTranscript(sessionDirs(), session)?.file;
	if (!main) return { unknown: "this session's transcript was not found" };
	const launchedIn = readLaunchDir(main);
	if (launchedIn === null)
		return { unknown: "this session's transcript names no folder" };
	const agents = readAgentFiles(subagentDirOf(main));
	if (agents.length === 0) return { agent: MAIN_READER, launchedIn };
	const [only, ...others] = readRunning(
		[
			{ agent: MAIN_READER, file: main },
			...agents.filter((a) => isRecent(a.file)),
		],
		sleep,
	);
	if (!only)
		return {
			unknown:
				"no running call of this session or its subagents matches this commit's shell",
		};
	return others.length === 0
		? { agent: only.agent, launchedIn }
		: {
				unknown: `${others.length + 1} of this session's agents are running this same command`,
			};
}
