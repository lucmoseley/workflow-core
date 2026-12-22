import fs from "node:fs";
import path from "node:path";
import { caught } from "./caught.js";
import { readJson } from "./file-read.js";
import { asObject } from "./json-shape.mts";

export interface CommonFields {
	repo: string | null;
	worktree: string | null;
	ticket: number | null;
	session_id: string | null;
	pin: string | null;
}

export type HookRoute =
	| "commit-paths"
	| "git-commit"
	| "land-merge"
	| "range-run"
	| "lander"
	| "hand-merge";

export interface HookRow extends CommonFields {
	kind: "hook";
	start: string | null;
	end: string;
	wall_ms: number | null;
	route: HookRoute;
	gate_set: "commit" | "range" | "all" | "merge" | "batch" | "tested";
	run_id: string | null;
	ms: Record<string, number> | null;
	rows_ms: Record<string, number>;
	exit: number;
	outcome: "passed" | "refused" | "killed";
	refusing_hook: "dispatcher" | "pre-commit" | "pre-commit.local" | null;
	refusing_row: string | null;
	fault_count: number;
	files: number | null;
	load1: number | null;
	working_sessions: number | null;
}

export interface CommitPathRow extends CommonFields {
	kind: "commit-path";
	start: string;
	end: string;
	wall_ms: number;
	run_id: string;
	mode: "commit" | "patch";
	outcome:
		| "committed"
		| "refused"
		| "git-refused"
		| "committed-unsettled"
		| "not-run"
		| "failed";
	pre_lock_ms: number;
	pre_lock: HookRow | null;
	pre_commit_ms: number | null;
	prepare_commit_msg_ms: number | null;
	commit_msg_ms: number | null;
	post_commit_ms: number | null;
	refusing_hook: string | null;
}

export type RangeOutcome =
	| "passed"
	| "refused"
	| "no-hook"
	| "no-verdict"
	| "unbuilt";

export interface LandSteps {
	fetch_ms: number | null;
	merged: boolean;
	merge_ms: number | null;
	merge_hook_ms: number | null;
	conflict: boolean;
	range_ms: number | null;
	range_outcome: RangeOutcome | null;
	range_refusing_row: string | null;
	range_files: number | null;
	range_base: string | null;
	range_head: string | null;
	range_skipped: boolean | null;
	push_ms: number | null;
	pre_push_ms: number | null;
}

interface LandRow extends CommonFields, LandSteps {
	kind: "land";
	start: string;
	end: string;
	wall_ms: number;
	outcome: string;
}

type CommitRun = HookRow | CommitPathRow | LandRow;

// guess, workflow-core#8054: a quarter for workflow-core#7948 plus slack
const KEEP_DAYS = 100;
const SHORTEST_MONTH_DAYS = 28;
const KEEP_MONTHS = Math.ceil(KEEP_DAYS / SHORTEST_MONTH_DAYS) + 1;

const monthOf = (at: Date): string => at.toISOString().slice(0, 7);

const monthIndex = (month: string): number =>
	Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1;

function pruneOld(dir: string, at: Date): void {
	const oldest = monthIndex(monthOf(at)) - (KEEP_MONTHS - 1);
	for (const name of fs.readdirSync(dir)) {
		const m = /^(\d{4}-\d{2})\.jsonl$/.exec(name);
		if (m?.[1] && monthIndex(m[1]) < oldest)
			fs.rmSync(path.join(dir, name), { force: true });
	}
}

export function readHandedHookRow(
	file: string,
	write: (text: string) => void,
): HookRow | null {
	const read = readJson(file);
	if (read.state === "unreadable")
		write(
			`commit-runs: could not read the handed hook row (${read.message}).\n`,
		);
	const row = read.state === "read" ? asObject(read.data) : null;
	return row?.kind === "hook" ? (row as unknown as HookRow) : null;
}

export function appendRun(
	dir: string,
	row: CommitRun,
	opts: { at?: Date; write?: (text: string) => void } = {},
): void {
	const at = opts.at ?? new Date();
	try {
		fs.mkdirSync(dir, { recursive: true });
		fs.appendFileSync(
			path.join(dir, `${monthOf(at)}.jsonl`),
			`${JSON.stringify(row)}\n`,
		);
		pruneOld(dir, at);
	} catch (e) {
		const { code, message } = caught(e);
		(opts.write ?? ((t) => process.stderr.write(t)))(
			`commit-runs: could not append the ${row.kind} row to ${dir} (${code ?? message}).\n`,
		);
	}
}
