import { spawnSync } from "node:child_process";
import fs from "node:fs";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect } from "vitest";
import { entryAt } from "./list-entry.mts";
import { noop } from "./noop.js";
import { runInProcessAsync } from "./run-in-process.js";

export const GUARD = path.join(__dirname, "..", "guard-jev-advisory.js");
export const REPORTER = path.join(__dirname, "..", "check-jev-flags.js");

export let dir: string;
export let sid: string;
let servers: Server[];

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "jev-advisory-"));
	sid = `test-session-${Math.random().toString(36).slice(2)}`;
	servers = [];
});

afterEach(async () => {
	for (const s of servers)
		await new Promise<void>((r) => {
			s.closeAllConnections();
			s.close(() => r());
		});
	fs.rmSync(dir, { recursive: true, force: true });
});

interface LogLine {
	at: string;
	session: string;
	outcome: string;
	why?: string;
	confidence?: number;
	fixOrFileConfidence?: number;
	fixOrFileTold?: boolean;
	tools?: string[];
	acted?: boolean;
	latencyMs?: number;
	retries?: number;
	model?: string;
	provider?: string;
	questionHash?: string;
	messageLen: number;
	messageHash: string;
	messageText?: string;
}

interface Seen {
	url: string;
	method: string;
	body: Record<string, unknown>;
}

// lucmoseley/mantahostels#1798
export function marker(name: string): string {
	const markers = path.join(dir, ".claude", "tmp", "markers");
	fs.mkdirSync(markers, { recursive: true });
	return path.join(markers, name);
}

export function readLogLines(): LogLine[] {
	const file = marker(".jev-advisory-log.jsonl");
	if (!fs.existsSync(file)) return [];
	return fs
		.readFileSync(file, "utf8")
		.split("\n")
		.filter((l) => l.trim())
		.map((l) => JSON.parse(l));
}

export async function stub(
	handler: (
		body: Record<string, unknown>,
		res: ServerResponse,
		req: IncomingMessage,
	) => void,
): Promise<string> {
	const server = http.createServer((req, res) => {
		let raw = "";
		req.on("data", (c) => {
			raw += c;
		});
		req.on("end", () => handler(JSON.parse(raw || "{}"), res, req));
	});
	servers.push(server);
	await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
	const addr = server.address();
	if (typeof addr === "string" || addr === null)
		throw new Error("the stub did not take a port");
	return `http://127.0.0.1:${addr.port}`;
}

export function buildBoth(probability: number, leaves = 0) {
	return {
		puts_choice: { type: "boolean", probability },
		leaves_problem: { type: "boolean", probability: leaves },
	};
}

export function answerWith(
	res: ServerResponse,
	probability: number,
	leaves = 0,
) {
	res.writeHead(200, { "content-type": "application/json" });
	res.end(JSON.stringify({ answers: buildBoth(probability, leaves) }));
}

export async function answering(
	probability: number,
	leaves = 0,
): Promise<{
	base: string;
	asks: Seen[];
}> {
	const asks: Seen[] = [];
	const base = await stub((body, res, req) => {
		asks.push({ url: req.url ?? "", method: req.method ?? "", body });
		answerWith(res, probability, leaves);
	});
	return { base, asks };
}

export async function run(
	text: string,
	env: NodeJS.ProcessEnv = {},
	payload: Record<string, unknown> = {},
) {
	const base: NodeJS.ProcessEnv = {
		...process.env,
		WFC_REPO_ROOT: dir,
		WFC_SECRETS_FILE: path.join(dir, "workflow-core", "secrets.env"),
	};
	for (const k of [
		"AI_GATEWAY_API_KEY",
		"WFC_JEV_ADVISORY",
		"WFC_JEV_BASE_URL",
		"WFC_JEV_ABORT_MS",
		"WFC_JEV_SWEEP_MS",
	])
		delete base[k];
	const res = await runInProcessAsync(GUARD, [], {
		stdin: JSON.stringify({
			hook_event_name: "Stop",
			session_id: sid,
			last_assistant_message: text,
			transcript_path: path.join(dir, "absent.jsonl"),
			...payload,
		}),
		cwd: dir,
		env: { ...base, ...env },
	});
	expect(res.status).toBe(0);
	return res;
}

export function gitleaksStub(code: number): string {
	const file = path.join(dir, `gitleaks-exit-${code}`);
	// #227
	fs.writeFileSync(file, `#!/bin/sh\ncat >/dev/null\nexit ${String(code)}\n`, {
		mode: 0o755,
	});
	return file;
}

export function buildCallable(base: string, extra: NodeJS.ProcessEnv = {}) {
	return {
		AI_GATEWAY_API_KEY: "test-key",
		WFC_JEV_BASE_URL: base,
		WFC_GITLEAKS: gitleaksStub(0),
		...extra,
	};
}

// #239
export const HAS_GITLEAKS =
	spawnSync("gitleaks", ["version"], { stdio: "ignore" }).status === 0;

export async function ask(
	text: string,
	probability: number,
	extra = {},
	leaves = 0,
) {
	const { base, asks } = await answering(probability, leaves);
	const res = await run(text, buildCallable(base, extra));
	return { res, asks };
}

// #174
export const UNREACHABLE = "http://127.0.0.1:1";

// #174
export const ABORT_MS = 3000;

// #255
export const ATTEMPTS = 2;

// #1024 guess
export const SHORT_ABORT_MS = 500;
export const SHORT_ABORT = { WFC_JEV_ABORT_MS: String(SHORT_ABORT_MS) };

export const neverAnswers = noop;

export async function outcomeOf(
	text: string,
	env: NodeJS.ProcessEnv = {},
): Promise<string> {
	await run(text, env);
	const lines = readLogLines();
	expect(lines).toHaveLength(1);
	return entryAt(lines, 0, "the advisory log line").outcome;
}

export function configWithDisabled(entries: string[]) {
	fs.mkdirSync(path.join(dir, ".claude"), { recursive: true });
	fs.writeFileSync(
		path.join(dir, ".claude", "workflow-core.json"),
		JSON.stringify({
			contract: 1,
			founder: "A Founder",
			tracker: "owner/repo",
			disabled: entries,
		}),
	);
}

export function saidBy(res: { stdout: string }): string {
	if (!res.stdout) return "";
	const parsed = JSON.parse(res.stdout);
	expect(parsed).not.toHaveProperty("decision");
	return String(parsed.systemMessage ?? "");
}

export const PLAIN =
	"Two ways to take this. Rebuild the index, or leave it stale.";
export const ROUND =
	"❓ **Q1** Which way?\n\n(A) Rebuild\nConfidence: 60% (50% - 70%). Cheap.";

export const WITH_SECRET = `Two ways to take this, and the key is AKIA${"Z3XQ7LMNB4RTVKWD"} — pick one.`;
