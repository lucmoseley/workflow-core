import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach } from "vitest";
import { dataOrThrow, readText } from "./file-read.js";
import { stubGhScript } from "./gh-stub.ts";
import { runInProcess } from "./run-in-process.js";
import { shellQuote } from "./sh-quote.mts";
import { readStopGuardReason, type StopRun } from "./stop-guard-testkit.ts";

// code-edges loads: ./sh-quote.mts

const GUARD = path.join(__dirname, "..", "guard-inventory.js");
export const PRICED = path.join(__dirname, "..", "guard-priced-options.js");
export const RULE = fs
	.readFileSync(
		path.resolve(__dirname, "../../docs/agents/rules/founder-deliverable.txt"),
		"utf8",
	)
	.split("\n")[0];

export let dir: string;
export let sid: string;
export let gh: string;

export const seedHost = () => {
	fs.mkdirSync(path.join(dir, ".claude"), { recursive: true });
	fs.writeFileSync(
		path.join(dir, ".claude", "workflow-core.json"),
		JSON.stringify({ tracker: "o/here" }),
	);
	serve({});
};

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "guard-inventory-"));
	sid = `test-session-${Math.random().toString(36).slice(2)}`;
	seedHost();
});
afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});

export function serve(data: unknown, script?: string) {
	fs.writeFileSync(path.join(dir, "response.json"), JSON.stringify({ data }));
	gh = stubGhScript(
		dir,
		script ??
			`#!/bin/sh\nprintf '%s\\n' "$*" >>${shellQuote(dir)}/calls\ncat ${shellQuote(dir)}/response.json\n`,
	).gh;
}

export const readCalls = () =>
	(dataOrThrow(readText(path.join(dir, "calls"))) ?? "").trim();

export const buildIssue = (state: string, comments?: unknown[]) => ({
	__typename: "Issue",
	state,
	...(comments ? { comments: { nodes: comments } } : {}),
});

export function arbiter(args: string[], session: string, cwd = dir) {
	const r = runInProcess(
		path.join(__dirname, "..", "session-arbiter.js"),
		args,
		{
			cwd,
			env: {
				...process.env,
				CLAUDE_CONFIG_DIR: path.join(dir, "config"),
				CLAUDE_PROJECT_DIR: dir,
				WFC_REPO_ROOT: dir,
				CLAUDE_CODE_SESSION_ID: session,
			},
		},
	);
	if (r.status !== 0) throw new Error(`arbiter ${args[0]}: ${r.stderr}`);
}

export function claim(n: number, session = sid) {
	arbiter(["claim-issue", String(n)], session);
}

export const run = (message: string | undefined, opts: Partial<StopRun> = {}) =>
	readStopGuardReason(GUARD, {
		dir,
		sid,
		message,
		job: true,
		...opts,
		env: { WFC_GH: gh, ...opts.env },
	});

export const ITEM = "waits on you:\n- #31 (send the reply to the client)";
export const RESULT = `Landed in abc1234.\n\n${ITEM}\n\nresult: shipped the parser — waits on you: #31`;
export const NOTHING =
	"Landed in abc1234.\n\nwaits on you: nothing\n\nresult: shipped the parser — nothing waits on you";
