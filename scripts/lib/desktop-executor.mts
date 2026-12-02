import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { parseJsonlRow } from "./jsonl.js";
import { noop } from "./noop.js";
import { powershellBin } from "./windows-host.js";

const SENTINEL = "@@wfc-desktop-end@@";
const LOAD_FAILED = "@@wfc-desktop-load-failed@@";
const SCRIPT = path.join(import.meta.dirname, "..", "desktop-helper.ps1");
// guess: a call measured 12–35 ms, but a busy window's tree walk takes seconds, #6308
const CALL_TIMEOUT_MS = 30_000;
// guess: twice the ~1 s the executor measured to load, room to exit on a closed stdin, #6308
const EXIT_WAIT_MS = 2000;
// guess: the last lines of a PowerShell error, enough to name it, #6308
const STDERR_TAIL = 4000;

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

function replyOf(block: string): Reply {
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
	const bin = opts.bin ?? powershellBin();
	const timeoutMs = opts.timeoutMs ?? CALL_TIMEOUT_MS;
	const child = spawn(
		bin,
		[
			"-NoProfile",
			"-NonInteractive",
			"-ExecutionPolicy",
			"Bypass",
			"-Command",
			"-",
		],
		{ stdio: ["pipe", "pipe", "pipe"], windowsHide: true },
	);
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
			return replyOf(await exchange(requestLine(request)));
		},
		close() {
			child.stdin.end();
			setTimeout(() => child.kill(), EXIT_WAIT_MS).unref();
		},
	};
}
