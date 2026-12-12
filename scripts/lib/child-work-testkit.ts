import type { SpawnSyncReturns } from "node:child_process";
import path from "node:path";
import { expect } from "vitest";
import { keptSpawn } from "./kept-spawn.js";
import { WORK_MS_LEAD } from "./work-timer-harness.js";

// #3383 measured under 0.3 s per case, 12 s or more for the quadratic forms at 40,000 characters
export const HANG_TIMEOUT_MS = 10_000;

// guess, #6284
export const CHILD_KILL_MS = 6 * HANG_TIMEOUT_MS;

export const MAIN_WORK_TIMER = path.join(
	__dirname,
	"main-work-timer-harness.js",
);
const WORK_TIMER = path.join(__dirname, "work-timer-harness.js");

export interface ChildWork {
	setup: string;
	work: string;
	hangMs?: number;
}

export function judgeWorkWithinHangTimeout(
	out: SpawnSyncReturns<string>,
	hangMs = HANG_TIMEOUT_MS,
) {
	expect(out.signal, "the child ran past CHILD_KILL_MS").toBeNull();
	const at = out.stderr.lastIndexOf(WORK_MS_LEAD);
	expect(at, out.stderr).toBeGreaterThanOrEqual(0);
	// #6284
	expect(
		Number.parseFloat(out.stderr.slice(at + WORK_MS_LEAD.length)),
		`the work ran past its ${hangMs} ms hang ceiling`,
	).toBeLessThan(hangMs);
	return {
		status: out.status,
		stdout: out.stdout,
		stderr: out.stderr.slice(0, at),
	};
}

export function runWorkWithinHangTimeout({ setup, work, hangMs }: ChildWork) {
	const script = `${setup}
require(${JSON.stringify(WORK_TIMER)}).startWorkTimer();
${work}`;
	return judgeWorkWithinHangTimeout(
		keptSpawn("timeout").spawnSync(process.execPath, ["-e", script], {
			encoding: "utf8",
			timeout: CHILD_KILL_MS,
		}),
		hangMs,
	);
}
