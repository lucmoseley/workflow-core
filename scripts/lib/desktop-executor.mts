import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { TreeElement, WindowFacts } from "./desktop-rules.mts";
import { inDesktopSession } from "./desktop-session.mts";
import { objectOrThrow, objectsOrThrow } from "./json-shape.mts";
import { parseJsonlRow } from "./jsonl.js";
import { noop } from "./noop.js";
import { malformedAnswerError } from "./outcome-error.js";

const SENTINEL = "@@wfc-desktop-end@@";
const LOAD_FAILED = "@@wfc-desktop-load-failed@@";
const SCRIPT = path.join(import.meta.dirname, "..", "desktop-helper.ps1");
// guess: a call measured 12–35 ms, but a busy window's tree walk takes seconds, workflow-core#6308
const CALL_TIMEOUT_MS = 30_000;
// guess: twice the ~1 s the executor measured to load, room to exit on a closed stdin, workflow-core#6308
const EXIT_WAIT_MS = 2000;
// guess: the last lines of a PowerShell error, enough to name it, workflow-core#6308
const STDERR_TAIL = 4000;

const EXECUTOR_ARGV = [
	"powershell.exe",
	"-NoProfile",
	"-NonInteractive",
	"-ExecutionPolicy",
	"Bypass",
	"-Command",
	"-",
];

const armour = (text: string) => Buffer.from(text, "utf8").toString("base64");

const loadLine = (script: string) =>
	`try { . ([scriptblock]::Create([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${armour(script)}')))) } catch { [Console]::Out.WriteLine('${LOAD_FAILED} ' + $_.Exception.Message); [Console]::Out.WriteLine('${SENTINEL}') }`;

const requestLine = (request: Record<string, unknown>) =>
	`Invoke-Wfc '${armour(JSON.stringify(request))}'`;

type OkReply = { ok: true } & Record<string, unknown>;
interface FailReply {
	ok: false;
	error: string;
}
type Reply = OkReply | FailReply;
export interface Executor {
	call: (request: Record<string, unknown>) => Promise<Reply>;
	close: () => void;
}

export interface Window {
	hwnd: number;
	pid?: number;
	process: string;
	className: string;
	aumid: string;
}
export type Element = TreeElement & {
	path: string;
	rect?: unknown;
	className?: string;
};
export type ExecReply = WindowFacts & {
	awareness?: string;
	windows?: Window[];
	appIds?: string[];
	elements?: Element[];
	truncated?: boolean;
	gray?: number[];
	width?: number;
	height?: number;
	savedWidth?: number;
	savedHeight?: number;
	focused?: boolean;
	why?: string;
	done?: number;
	stopped?: string | null;
	restored?: boolean;
	tick?: number | null;
	centre?: number[] | null;
	offscreen?: boolean;
};

const SCALARS: Record<string, string> = {
	awareness: "string",
	truncated: "boolean",
	width: "number",
	height: "number",
	savedWidth: "number",
	savedHeight: "number",
	focused: "boolean",
	why: "string",
	done: "number",
	restored: "boolean",
	offscreen: "boolean",
	process: "string",
	className: "string",
};
const NULLABLE: Record<string, string> = { stopped: "string", tick: "number" };
const LISTS: Record<string, string> = {
	appIds: "string",
	gray: "number",
	childIds: "string",
};
const NULLABLE_LISTS: Record<string, string> = { centre: "number" };
const ROWS: Record<string, Record<string, "string" | "number">> = {
	windows: {
		hwnd: "number",
		process: "string",
		className: "string",
		aumid: "string",
	},
	elements: { path: "string" },
	focusChain: {},
	targetChain: {},
};

const OWED: Record<string, readonly (keyof ExecReply)[]> = {
	dpi: ["awareness"],
	windows: ["windows"],
	startApps: ["appIds"],
	facts: ["process", "className", "childIds", "focusChain"],
	tree: ["elements", "truncated"],
	capture: ["width", "height"],
	input: ["done", "stopped", "restored"],
	focus: ["focused"],
};

function owedFields(
	request: Record<string, unknown>,
): readonly (keyof ExecReply)[] {
	const owed = OWED[String(request.op)] ?? [];
	return request.op === "facts" && request.path !== undefined
		? [...owed, "targetChain"]
		: owed;
}

const present = (reply: OkReply, table: Record<string, unknown>) =>
	Object.entries(table).filter(([k]) => reply[k] !== undefined);

function checkList(v: unknown, field: string, kind: string) {
	if (!Array.isArray(v) || v.some((x) => typeof x !== kind))
		throw malformedAnswerError(
			`the executor's ${field} is not a list of ${kind}s`,
		);
}

function parseExecReply(
	reply: OkReply,
	owed: readonly (keyof ExecReply)[],
): ExecReply {
	const missing = owed.filter((k) => reply[k] === undefined);
	if (missing.length > 0)
		throw malformedAnswerError(
			`the executor's reply has no ${missing.join(", ")}`,
		);
	for (const [k, kind] of present(reply, SCALARS))
		if (typeof reply[k] !== kind)
			throw malformedAnswerError(`the executor's ${k} is not a ${kind}`);
	for (const [k, kind] of present(reply, NULLABLE))
		if (reply[k] !== null && typeof reply[k] !== kind)
			throw malformedAnswerError(
				`the executor's ${k} is neither a ${kind} nor null`,
			);
	for (const [k, kind] of present(reply, LISTS))
		checkList(reply[k], k, String(kind));
	for (const [k, kind] of present(reply, NULLABLE_LISTS))
		if (reply[k] !== null) checkList(reply[k], k, String(kind));
	for (const [k, fields] of Object.entries(ROWS))
		if (reply[k] !== undefined)
			objectsOrThrow(reply[k], `the executor's ${k}`, fields);
	return objectOrThrow(reply, "the executor's reply") as ExecReply;
}

export async function callExecutor(
	executor: Executor,
	request: Record<string, unknown>,
): Promise<ExecReply> {
	const reply = await executor.call(request);
	if (!reply.ok) throw new Error(reply.error);
	return parseExecReply(reply, owedFields(request));
}

function parseReply(block: string): Reply {
	const row = parseJsonlRow(block.trim().split(/\r?\n/).at(-1) ?? "");
	if (row?.ok === true) return { ...row, ok: true };
	if (row?.ok === false && typeof row.error === "string")
		return { ok: false, error: row.error };
	return {
		ok: false,
		error: `the executor's reply was not JSON: ${block.trim().slice(0, 300)}`,
	};
}

export async function startExecutor(
	opts: { bin?: string; script?: string; timeoutMs?: number } = {},
): Promise<Executor> {
	const launch = inDesktopSession(EXECUTOR_ARGV);
	const timeoutMs = opts.timeoutMs ?? CALL_TIMEOUT_MS;
	const child = spawn(opts.bin ?? launch.bin, launch.args, {
		stdio: ["pipe", "pipe", "pipe"],
		windowsHide: true,
	});
	let buffered = "";
	let stderr = "";
	const waiting: ((block: string | Error) => void)[] = [];
	let ended = false;
	const endAll = (e: Error) => {
		ended = true;
		for (const w of waiting.splice(0)) w(e);
	};
	child.stdout.setEncoding("utf8");
	child.stderr.setEncoding("utf8");
	child.stderr.on("data", (d: string) => {
		stderr = (stderr + d).slice(-STDERR_TAIL);
	});
	child.stdout.on("data", (d: string) => {
		buffered += d;
		while (true) {
			const at = buffered.indexOf(SENTINEL);
			if (at === -1) return;
			const block = buffered.slice(0, at);
			buffered = buffered.slice(at + SENTINEL.length).replace(/^\r?\n/, "");
			waiting.shift()?.(block);
		}
	});
	child.on("error", (e) => endAll(e));
	child.on("exit", (code) =>
		endAll(
			new Error(
				`powershell.exe exited (${code})${stderr ? `: ${stderr.trim()}` : ""}`,
			),
		),
	);
	child.stdin.on("error", noop);

	const exchange = (line: string) =>
		new Promise<string>((resolve, reject) => {
			if (ended) return reject(new Error("powershell.exe is not running"));
			const timer = setTimeout(() => {
				const i = waiting.indexOf(settle);
				if (i !== -1) waiting.splice(i, 1);
				reject(new Error(`powershell.exe gave no reply in ${timeoutMs} ms`));
				child.kill();
			}, timeoutMs);
			function settle(block: string | Error) {
				clearTimeout(timer);
				if (block instanceof Error) reject(block);
				else resolve(block);
			}
			waiting.push(settle);
			child.stdin.write(`${line}\n`);
		});

	const script = opts.script ?? fs.readFileSync(SCRIPT, "utf8");
	const loaded = await exchange(loadLine(script));
	const failed = loaded.indexOf(LOAD_FAILED);
	if (failed !== -1) {
		child.kill();
		throw new Error(
			`the executor did not load: ${loaded.slice(failed + LOAD_FAILED.length).trim()}`,
		);
	}
	return {
		async call(request) {
			return parseReply(await exchange(requestLine(request)));
		},
		close() {
			child.stdin.end();
			setTimeout(() => child.kill(), EXIT_WAIT_MS).unref();
		},
	};
}
