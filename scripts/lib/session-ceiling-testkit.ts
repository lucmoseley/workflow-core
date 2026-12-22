import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach } from "vitest";
import { recordsDir } from "./hook-record.js";
import { runInProcess } from "./run-in-process.js";
import { readStopGuardBlock, type StopRun } from "./stop-guard-testkit.ts";

const GUARD = path.join(__dirname, "..", "guard-session-ceiling.js");
export const PAST_WIND_UP = 214_000;
export const PAST_TURN_BAND = 140;
export const PAST_TRIPWIRE = 480_000;

export let dir: string;
export let sid: string;

export const writeTranscript = (
	totals: number[],
	extra: object[] = [],
): string => {
	const file = path.join(dir, `${sid}.jsonl`);
	const lines = totals.map((t, i) =>
		JSON.stringify({
			type: "assistant",
			timestamp: "2026-08-28T00:00:00Z",
			requestId: `req_${String(i)}`,
			message: {
				usage: {
					input_tokens: 1,
					cache_creation_input_tokens: 1,
					cache_read_input_tokens: t - 2,
				},
			},
		}),
	);
	fs.writeFileSync(
		file,
		`${[...lines, ...extra.map((r) => JSON.stringify(r))].join("\n")}\n`,
	);
	return file;
};

export const run = (over: Partial<StopRun> = {}) => {
	const block = readStopGuardBlock(GUARD, {
		dir,
		sid,
		config: dir,
		transcript: path.join(dir, `${sid}.jsonl`),
		env: { WFC_DISPATCH_ROOT: dir },
		message: "result: done",
		...over,
	});
	const notice = (block as { systemMessage?: string } | null)?.systemMessage;
	return {
		blocked: block?.decision === "block",
		reason: block?.reason ?? "",
		notice: notice ?? "",
	};
};

export const claim = (issue: number, session = sid) => {
	const r = runInProcess(
		path.join(__dirname, "..", "session-arbiter.js"),
		["claim-issue", String(issue)],
		{
			cwd: dir,
			env: {
				...process.env,
				CLAUDE_CODE_SESSION_ID: session,
				CLAUDE_PROJECT_DIR: dir,
				WFC_REPO_ROOT: dir,
				CLAUDE_CONFIG_DIR: dir,
			},
		},
	);
	if (r.status !== 0) throw new Error(`arbiter claim-issue: ${r.stderr}`);
};

export const writeTurns = (count: number, ctx = 50_000, perResponse = 1) => {
	const lines: string[] = [];
	for (let i = 0; i < count; i++)
		for (let r = 0; r < perResponse; r++)
			lines.push(
				JSON.stringify({
					type: "assistant",
					requestId: `req_${String(i)}`,
					uuid: `u-${String(i)}-${String(r)}`,
					message: {
						usage: { input_tokens: 2, cache_read_input_tokens: ctx - 2 },
					},
				}),
			);
	fs.writeFileSync(path.join(dir, `${sid}.jsonl`), `${lines.join("\n")}\n`);
};

export const readOutcomes = (): string[] => {
	const crumbDir = recordsDir(dir);
	return fs
		.readdirSync(crumbDir)
		.filter((f) => f.startsWith(".hook-ran-guard-session-ceiling-"))
		.flatMap((f) =>
			fs.readFileSync(path.join(crumbDir, f), "utf8").trim().split("\n"),
		)
		.filter(Boolean)
		.map((l) => JSON.parse(l).outcome);
};

beforeEach(() => {
	dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ceiling-")));
	sid = `s-${Math.random().toString(36).slice(2)}`;
});

afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});
