import path from "node:path";
import { expect } from "vitest";
import { keptSpawn } from "./kept-spawn.js";
import { runInProcess } from "./run-in-process";

export interface StopBlock {
	decision: string;
	reason: string;
}

export interface StopRun {
	dir: string;
	sid: string;
	message?: string;
	transcript?: string;
	job?: boolean | string;
	config?: string;
	env?: NodeJS.ProcessEnv;
	payload?: Record<string, unknown>;
	stdin?: string;
	worktree?: string;
}

// #3383 measured under 0.3 s per case, 12 s or more for the quadratic forms at 40,000 characters
export const HANG_TIMEOUT_MS = 10_000;
// guess, #6284
const CHILD_KILL_MS = 6 * HANG_TIMEOUT_MS;
const WORK_MS_LEAD = "\nwork-ms:";

export interface ChildWork {
	setup: string;
	work: string;
	cwd?: string;
	env?: NodeJS.ProcessEnv;
	input?: string;
}

export function runWorkWithinHangTimeout({
	setup,
	work,
	cwd,
	env,
	input,
}: ChildWork) {
	const script = `${setup}
const workStart = performance.now();
${work}
process.stderr.write(${JSON.stringify(WORK_MS_LEAD)} + (performance.now() - workStart));`;
	const out = keptSpawn("timeout").spawnSync(process.execPath, ["-e", script], {
		cwd,
		env,
		input,
		encoding: "utf8",
		timeout: CHILD_KILL_MS,
	});
	expect(out.signal, "the child ran past CHILD_KILL_MS").toBeNull();
	const at = out.stderr.lastIndexOf(WORK_MS_LEAD);
	expect(at, out.stderr).toBeGreaterThanOrEqual(0);
	// #6284
	expect(
		Number(out.stderr.slice(at + WORK_MS_LEAD.length)),
		"the work ran past HANG_TIMEOUT_MS",
	).toBeLessThan(HANG_TIMEOUT_MS);
	return {
		status: out.status,
		stdout: out.stdout,
		stderr: out.stderr.slice(0, at),
	};
}

function stopGuardInput({
	dir,
	sid,
	message,
	transcript = path.join(dir, "absent.jsonl"),
	job = false,
	config = path.join(dir, "config"),
	env: extra = {},
	payload = {},
	stdin,
	worktree,
}: StopRun): { env: NodeJS.ProcessEnv; stdin: string } {
	const env: NodeJS.ProcessEnv = {
		...process.env,
		CLAUDE_CONFIG_DIR: config,
		CLAUDE_PROJECT_DIR: worktree ?? dir,
		WFC_REPO_ROOT: dir,
	};
	if (job) env.CLAUDE_JOB_DIR = job === true ? path.join(dir, "job") : job;
	for (const [k, v] of Object.entries(extra))
		if (v === undefined) delete env[k];
		else env[k] = v;
	return {
		env,
		stdin:
			stdin ??
			JSON.stringify({
				session_id: sid,
				hook_event_name: "Stop",
				...(message === undefined ? {} : { last_assistant_message: message }),
				transcript_path: transcript,
				...(worktree === undefined ? {} : { cwd: worktree }),
				...payload,
			}),
	};
}

function parseBlock(status: number | null, stdout: string): StopBlock | null {
	expect(status).toBe(0);
	return stdout.trim() ? JSON.parse(stdout) : null;
}

export function readStopGuardBlock(
	guard: string,
	run: StopRun,
): StopBlock | null {
	const { env, stdin } = stopGuardInput(run);
	const out = runInProcess(guard, [], {
		stdin,
		cwd: run.worktree ?? run.dir,
		env,
	});
	return parseBlock(out.status, out.stdout);
}

export function readStopGuardBlockWithin(
	guard: string,
	run: StopRun,
): StopBlock | null {
	const { env, stdin } = stopGuardInput(run);
	const out = keptSpawn("timeout").spawnSync(process.execPath, [guard], {
		input: stdin,
		cwd: run.worktree ?? run.dir,
		env,
		encoding: "utf8",
		timeout: HANG_TIMEOUT_MS,
	});
	expect(out.signal, "the guard ran past HANG_TIMEOUT_MS").toBeNull();
	return parseBlock(out.status, out.stdout);
}

export function spawnStopGuard(
	guard: string,
	run: StopRun,
): Promise<StopBlock | null> {
	const { env, stdin } = stopGuardInput(run);
	const child = keptSpawn("concurrent").spawn(process.execPath, [guard], {
		cwd: run.worktree ?? run.dir,
		env,
		stdio: ["pipe", "pipe", "inherit"],
	});
	let stdout = "";
	child.stdout.setEncoding("utf8");
	child.stdout.on("data", (chunk: string) => {
		stdout += chunk;
	});
	child.stdin.end(stdin);
	return new Promise<StopBlock | null>((resolve, reject) => {
		child.on("error", reject);
		child.on("close", (status) => resolve(parseBlock(status, stdout)));
	});
}

export function readStopGuardReason(guard: string, run: StopRun): string {
	const block = readStopGuardBlock(guard, run);
	if (!block) return "";
	expect(block.decision).toBe("block");
	return block.reason;
}
