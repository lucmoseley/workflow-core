import { expect } from "vitest";
import { keptSpawn } from "./kept-spawn.js";
import { HANG_TIMEOUT_MS } from "./stop-guard-testkit.ts";

// guess, #6284
const CHILD_KILL_MS = 6 * HANG_TIMEOUT_MS;
const WORK_MS_LEAD = "\nwork-ms:";

export interface ChildWork {
	setup: string;
	work: string;
}

export function runWorkWithinHangTimeout({ setup, work }: ChildWork) {
	const script = `${setup}
const workStart = performance.now();
${work}
process.stderr.write(${JSON.stringify(WORK_MS_LEAD)} + (performance.now() - workStart));`;
	const out = keptSpawn("timeout").spawnSync(process.execPath, ["-e", script], {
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
