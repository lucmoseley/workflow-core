const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { parseJsonlRow } = require("./jsonl.js");
const { noop } = require("./noop.js");
const { powershellBin } = require("./windows-host.js");

const SENTINEL = "@@wfc-desktop-end@@";
const LOAD_FAILED = "@@wfc-desktop-load-failed@@";
const SCRIPT = path.join(__dirname, "..", "desktop-helper.ps1");
// guess: a busy window's tree walk takes seconds, #6308
const CALL_TIMEOUT_MS = 30_000;

/** @param {string} text */
const armour = (text) => Buffer.from(text, "utf8").toString("base64");

/**
 * @param {string} script
 */
const loadLine = (script) =>
	`try { . ([scriptblock]::Create([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${armour(script)}')))) } catch { [Console]::Out.WriteLine('${LOAD_FAILED} ' + $_.Exception.Message); [Console]::Out.WriteLine('${SENTINEL}') }`;

/**
 * @param {Record<string, unknown>} request
 */
const requestLine = (request) =>
	`Invoke-Wfc '${armour(JSON.stringify(request))}'`;

/**
 * @typedef {{ok: true} & Record<string, unknown>} OkReply
 * @typedef {{ok: false, error: string}} FailReply
 * @typedef {OkReply | FailReply} Reply
 * @typedef {{call: (request: Record<string, unknown>) => Promise<Reply>, close: () => void}} Executor
 */

/**
 * @param {{bin?: string, script?: string, timeoutMs?: number}} [opts]
 * @returns {Promise<Executor>}
 */
async function startExecutor(opts = {}) {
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
	/** @type {((block: string | Error) => void)[]} */
	const waiting = [];
	let ended = false;
	const endAll = (/** @type {Error} */ e) => {
		ended = true;
		for (const w of waiting.splice(0)) w(e);
	};
	child.stdout.setEncoding("utf8");
	child.stderr.setEncoding("utf8");
	child.stderr.on("data", (d) => {
		stderr = (stderr + d).slice(-4000);
	});
	child.stdout.on("data", (d) => {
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

	/** @param {string} line */
	const exchange = (line) =>
		new Promise((resolve, reject) => {
			if (ended) return reject(new Error("powershell.exe is not running"));
			const timer = setTimeout(() => {
				const i = waiting.indexOf(settle);
				if (i !== -1) waiting.splice(i, 1);
				reject(new Error(`powershell.exe gave no reply in ${timeoutMs} ms`));
				child.kill();
			}, timeoutMs);
			/** @param {string | Error} block */
			function settle(block) {
				clearTimeout(timer);
				if (block instanceof Error) reject(block);
				else resolve(block);
			}
			waiting.push(settle);
			child.stdin.write(`${line}\n`);
		});

	const script = opts.script ?? fs.readFileSync(SCRIPT, "utf8");
	const loaded = String(await exchange(loadLine(script)));
	const failed = loaded.indexOf(LOAD_FAILED);
	if (failed !== -1) {
		child.kill();
		throw new Error(
			`the executor did not load: ${loaded.slice(failed + LOAD_FAILED.length).trim()}`,
		);
	}
	return {
		async call(request) {
			const block = /** @type {string} */ (
				await exchange(requestLine(request))
			);
			const row = parseJsonlRow(block.trim().split(/\r?\n/).at(-1) ?? "");
			return /** @type {Reply} */ (
				row ?? {
					ok: false,
					error: `the executor's reply was not JSON: ${block.trim().slice(0, 300)}`,
				}
			);
		},
		close() {
			child.stdin.end();
			setTimeout(() => child.kill(), 2000).unref();
		},
	};
}

module.exports = { SENTINEL, loadLine, requestLine, startExecutor };
