import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, vi } from "vitest";
import { ignoreFailure } from "./caught.js";
import { writeClaudeStub } from "./claude-stub.ts";
import {
	buildHeadlessBranch,
	type HeadlessMode,
	readHeadlessCalls,
	writeHeadlessFake,
} from "./headless-run-fake.ts";
import { stop } from "./headless-runs.js";
import { headlessStore } from "./headless-runs-testkit.ts";
import { runInProcessAsync } from "./run-in-process.js";

// code-edges loads: ./cli-args.js
const SCRIPT = path.join(__dirname, "headless-sessions.js");
export const KEY = "sk-fake-overflow-0123456789";
export const KEY_VAR = "WFC_TEST_OVERFLOW_KEY";

export let tmp: string;
let home: string;
export let refill: string;
export let config: string;
export let secrets: string;
export let target: string;
let fakeOut: string;
export let seat: string;

beforeEach(() => {
	tmp = fs.mkdtempSync(path.join(os.tmpdir(), "headless-"));
	home = path.join(tmp, "home");
	refill = path.join(tmp, "refill");
	config = path.join(tmp, "config");
	secrets = path.join(config, "workflow-core", "secrets.env");
	target = path.join(tmp, "target");
	fakeOut = path.join(tmp, "fake-out");
	seat = path.join(home, ".claude2");
	for (const d of [
		path.join(home, ".claude"),
		seat,
		path.dirname(secrets),
		target,
		fakeOut,
	])
		fs.mkdirSync(d, { recursive: true });
	fs.writeFileSync(
		path.join(home, ".claude", "refill-seats"),
		`${path.join(home, ".claude2")}\n~/.claude2 api key=${KEY_VAR} grant=200 cycle-day=20\n`,
	);
	fs.writeFileSync(secrets, `OTHER=1\n${KEY_VAR}=${KEY}\n`);
	writeClaudeStub(path.join(tmp, "claude"), [
		buildHeadlessBranch(path.join(tmp, "claude-p")),
	]);
	fakeMode("hold");
	vi.stubEnv("WFC_REFILL_DIR", refill);
});

afterEach(async () => {
	const store = headlessStore(refill);
	for (const job of fs.existsSync(store) ? fs.readdirSync(store) : [])
		await stop(job, { graceMs: 0 });
	const seen = readSeenOrNull();
	if (seen?.grandchild) killQuietly(seen.grandchild);
	fs.rmSync(tmp, { recursive: true, force: true });
});

function killQuietly(pid: number) {
	ignoreFailure(() => process.kill(pid, "SIGKILL"));
}

export const buildEnv = (extra: Record<string, string> = {}) => ({
	PATH: process.env.PATH ?? "",
	HOME: home,
	WFC_REFILL_DIR: refill,
	WFC_CLAUDE_BIN: path.join(tmp, "claude"),
	WFC_SECRETS_FILE: secrets,
	...extra,
});

export const cli = (args: string[], extra: Record<string, string> = {}) =>
	runInProcessAsync(SCRIPT, args, { env: buildEnv(extra) });

export const launch = (extra: Record<string, string> = {}, key = KEY_VAR) =>
	cli(
		[
			"launch",
			"--key",
			key,
			"--cwd",
			target,
			"--budget",
			"12.5",
			"/implement 7",
		],
		extra,
	);

export const fakeMode = (mode: HeadlessMode) =>
	writeHeadlessFake(path.join(tmp, "claude-p"), {
		log: path.join(fakeOut, "calls.jsonl"),
		mode,
	});

export const readSeenOrNull = () =>
	readHeadlessCalls(path.join(fakeOut, "calls.jsonl")).at(-1) ?? null;

export const flag = (argv: string[], name: string) =>
	argv[argv.indexOf(name) + 1];
