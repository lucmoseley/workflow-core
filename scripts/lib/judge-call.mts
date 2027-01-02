import fs from "node:fs";
import path from "node:path";
import { readJobRow } from "./burn-mode.js";
import { caught, ignoreFailure } from "./caught.js";
import { now } from "./check.js";
import {
	JUDGE_REFUSED_EXIT,
	JUDGE_TIMEOUT_EXIT,
	spawnJudge,
} from "./gate-judge-mode.js";
import { hostRoot } from "./host-root.js";
import { isObject } from "./json-shape.mts";
import { markersDir } from "./marker-root.js";

// measured 23 of 328 dated-gate calls over 30 s, 5 over 40 s, workflow-core#8429
const JUDGE_BOUND_MS = 40_000; // ruling:R8429-1

// measured median 4.6 s, fastest 2.8 s of 153 calls, workflow-core#8433
export const MIN_BOUND_MS = 5000;

export const TOO_LITTLE_TIME = "too little of the hook's time was left for it";

const lastLine = (stderr: string) =>
	(stderr.trim().split("\n").at(-1) ?? "").replace(/^claude-child: /, "");

interface JudgeRun {
	status: number | null;
	signal: NodeJS.Signals | null;
	error?: Error;
	stdout: string;
	stderr: string;
}

export type JudgePort = (
	prompt: string,
	opts: { boundMs: number; env: NodeJS.ProcessEnv; schema: object },
) => JudgeRun;

export const launchJudge: JudgePort = (prompt, { boundMs, env, schema }) =>
	spawnJudge(prompt, { boundMs, env, ...readJobRow(env), schema });

function nameLaunchFault(r: JudgeRun, boundMs: number): string | null {
	const bound = `${Math.round(boundMs / 100) / 10} s`;
	if (r.error && caught(r.error).code !== "ETIMEDOUT")
		return `the launcher did not run: ${caught(r.error).message}`;
	if (r.error || r.signal || r.status === JUDGE_TIMEOUT_EXIT)
		return `the judge did not answer within ${bound}`;
	if (r.status === JUDGE_REFUSED_EXIT)
		return `the launch was refused: ${lastLine(r.stderr)}`;
	if (r.status !== 0)
		return `the judge exited ${r.status}${r.stderr.trim() ? `: ${lastLine(r.stderr)}` : ""}`;
	return null;
}

export function callJudge<T>(
	prompt: string,
	{
		schema,
		parse,
		boundMs,
		env,
		judge,
	}: {
		schema: object;
		parse: (value: unknown) => T | null;
		boundMs: number;
		env: NodeJS.ProcessEnv;
		judge: JudgePort;
	},
): { reading: T } | { why: string } {
	let r: JudgeRun;
	try {
		r = judge(prompt, { boundMs, env, schema });
	} catch (e) {
		return { why: `the judge was not launched: ${caught(e).message}` };
	}
	const why = nameLaunchFault(r, boundMs);
	if (why) return { why };
	let row: unknown;
	try {
		row = JSON.parse(r.stdout);
	} catch {
		return { why: "the judge's reply was not JSON" };
	}
	if (!isObject(row) || row.is_error === true)
		return {
			why: `the judge's call failed${isObject(row) && typeof row.result === "string" ? `: ${row.result.split("\n")[0]}` : ""}`,
		};
	const reading = parse(row.structured_output);
	return reading
		? { reading }
		: { why: "the judge's reply did not fit its schema" };
}

export const callLogPath = (log: string) =>
	path.join(markersDir(hostRoot()), log);

export function logCall(log: string, record: Record<string, unknown>) {
	ignoreFailure(() =>
		fs.appendFileSync(
			callLogPath(log),
			`${JSON.stringify({ at: new Date(now()).toISOString(), ...record })}\n`,
		),
	);
}

// workflow-core#5011
export const isJudgeOff = (env: NodeJS.ProcessEnv) =>
	env.WFC_GATE_JUDGE === "off" && Boolean(env.VITEST_WORKER_ID);

export { JUDGE_BOUND_MS };
