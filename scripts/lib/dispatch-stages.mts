import { admittedCores } from "./guard-dispatch.js";

// guess, #6332: #6284's 300 KB command and two tenfold steps below it
export const STAGE_SIZES = [3000, 30_000, 300_000];
// guess, #6332
export const WARM_BYTES = 1000;

// #6284
export function buildLargeCommand(bytes: number, mark = "a") {
	const frame = `gh issue create --title t --body "${mark}bcd" --label kind:ticket`;
	const run = " ".repeat(Math.max(0, Math.floor((bytes - frame.length) / 3)));
	return `gh issue create --title t --body "${mark}${run}b${run}c${run}d" --label kind:ticket`;
}

export function timed(work: () => unknown) {
	const start = performance.now();
	work();
	return performance.now() - start;
}

export function measureStages(bytes: number, mark?: string) {
	const raw = JSON.stringify({
		hook_event_name: "PreToolUse",
		tool_name: "Bash",
		tool_input: { command: buildLargeCommand(bytes, mark) },
	});
	let payload: Record<string, unknown> = {};
	const parseMs = timed(() => {
		payload = JSON.parse(raw);
	});
	const admitMs = timed(() => admittedCores("PreToolUse", payload));
	return { bytes: raw.length, parseMs, admitMs };
}
