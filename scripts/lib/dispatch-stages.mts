import { withGitReadMemo } from "./git-read-memo.js";
import { admittedCores } from "./guard-dispatch.js";
import { hostAdapters } from "./guard-host-ports.js";
import { dispatch } from "./guard-judge.js";
import { hostRoot } from "./host-root.js";
import { asObject } from "./json-shape.mts";
import { noop } from "./noop.js";
import { declaredRunners } from "./workflow-core-config.js";

// guess, workflow-core#6332
export const STAGE_SIZES = [3000, 30_000, 300_000];
// guess, workflow-core#6332
export const WARM_BYTES = 1000;
// measured, the 350 KB incident payload, workflow-core#6688
const BASH_C_COMMAND_BYTES = 350_000;
const C_WORD = "x -c y ";
const BASH_C_TAIL = "; gh issue edit 5 --body x";

// workflow-core#6284
function buildLargeCommand(bytes: number, mark = "a") {
	const frame = `gh issue create --title t --body "${mark}bcd" --label kind:ticket`;
	const run = " ".repeat(Math.max(0, Math.floor((bytes - frame.length) / 3)));
	return `gh issue create --title t --body "${mark}${run}b${run}c${run}d" --label kind:ticket`;
}

export function buildBashCWordsCommand(bytes: number) {
	const frame = (run: string) => `bash -c "${run}${BASH_C_TAIL}"`;
	const room = bytes - frame("").length;
	return frame(C_WORD.repeat(Math.max(0, Math.floor(room / C_WORD.length))));
}

export function parseByteCount(text: string) {
	const bytes = Number(text);
	return Number.isInteger(bytes) && bytes > 0 ? bytes : undefined;
}

export function parseBytesFlag(flag: string | undefined) {
	return flag === undefined ? BASH_C_COMMAND_BYTES : parseByteCount(flag);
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
		payload = asObject(JSON.parse(raw)) ?? {};
	});
	const admitMs = timed(() => admittedCores("PreToolUse", payload));
	return { bytes: raw.length, parseMs, admitMs };
}

interface CoreTime {
	name: string;
	decideMs: number;
}

export function measureCores(command: string, only?: string) {
	const payload = {
		hook_event_name: "PreToolUse",
		tool_name: "Bash",
		tool_input: { command },
		session_id: "measure-cores",
		cwd: process.cwd(),
	};
	const root = hostRoot(process.cwd());
	const times: CoreTime[] = [];
	const { admitMs, verdict } = withGitReadMemo(() => {
		let cores: ReturnType<typeof admittedCores> = [];
		const ms = timed(() => {
			cores = admittedCores("PreToolUse", payload, only, {
				runners: () => declaredRunners(root),
			});
		});
		for (const core of cores) {
			if (!("decide" in core)) continue;
			const decide = core.decide;
			core.decide = (subject, ctx) => {
				const start = performance.now();
				try {
					return decide(subject, ctx);
				} finally {
					times.push({
						name: core.name,
						decideMs: performance.now() - start,
					});
				}
			};
		}
		const { output } = dispatch(cores, {
			payload,
			root,
			adapters: hostAdapters(root, noop),
			logFor: () => noop,
			disabled: () => false,
			persistChars: () => Number.POSITIVE_INFINITY,
		});
		return { admitMs: ms, verdict: output?.permissionDecision };
	});
	return {
		bytes: command.length,
		admitMs,
		verdict,
		cores: times.sort((a, b) => b.decideMs - a.decideMs),
	};
}
