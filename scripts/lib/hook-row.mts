import { TIMEOUT_EXIT } from "./budget-exit.mts";
import type { HookContext } from "./commit-run-fields.mts";
import type { HookRoute, HookRow } from "./commit-runs.mts";
import { asObject } from "./json-shape.mts";
import { statusSignal } from "./signal-status.js";

interface HookArgs {
	exit: string;
	gates: string;
	route: string;
	runId: string;
	t0: string;
	t1: string;
	load: string;
}

type Spool = string[][];

export const parseSpool = (text: string): Spool =>
	text
		.split("\n")
		.filter(Boolean)
		.map((line) => line.split("\t"));

const numberOr = (text: string | undefined): number | null => {
	const n = Number(text);
	return text && Number.isFinite(n) ? n : null;
};

function segments(
	marks: { name: string; at: number }[],
	t0: number | null,
	t1: number | null,
): Record<string, number> | null {
	if (t0 === null || t1 === null) return null;
	const ms: Record<string, number> = {};
	const add = (name: string, from: number, to: number) => {
		ms[name] = (ms[name] ?? 0) + Math.round((to - from) * 1000);
	};
	add("glue", t0, marks[0]?.at ?? t1);
	marks.forEach((m, i) => {
		add(m.name, m.at, marks[i + 1]?.at ?? t1);
	});
	return ms;
}

function verdictOf(
	spool: Spool,
	exit: number,
): Pick<HookRow, "outcome" | "refusing_hook" | "refusing_row" | "fault_count"> {
	const refused = spool.filter((l) => l[0] === "x").map((l) => l[1] || null);
	const rows = spool
		.filter((l) => l[0] === "r")
		.map((l) => ({ id: l[1] ?? "", exit: Number(l[3]), policy: l[4] }));
	const rowFaults = rows.filter((r) => r.exit !== 0).length;
	if (exit === 0)
		return {
			outcome: "passed",
			refusing_hook: null,
			refusing_row: null,
			fault_count: rowFaults,
		};
	const first = refused[0] ?? null;
	const inDispatcher = refused.includes("dispatcher");
	const outcome =
		statusSignal(exit) !== null || exit === TIMEOUT_EXIT ? "killed" : "refused";
	const faultCount =
		(inDispatcher ? Math.max(rowFaults, 1) : rowFaults) +
		Math.max(refused.length, 1) -
		(inDispatcher ? 1 : 0);
	if (first === "dispatcher")
		return {
			outcome,
			refusing_hook: "dispatcher",
			refusing_row:
				rows.find((r) => r.exit !== 0 && r.policy === "gate")?.id ?? null,
			fault_count: faultCount,
		};
	return {
		outcome,
		refusing_hook: first === "local" ? "pre-commit.local" : "pre-commit",
		refusing_row: first,
		fault_count: faultCount,
	};
}

export function contextIn(spool: Spool): HookContext | null {
	const line = spool.find((l) => l[0] === "c")?.[1];
	if (line === undefined) return null;
	let parsed: unknown;
	try {
		parsed = JSON.parse(line);
	} catch {
		return null;
	}
	const c = asObject(parsed);
	return c && typeof c.dir === "string" && asObject(c.fields)
		? (c as unknown as HookContext)
		: null;
}

interface Clock {
	now: number;
	uptime: number | null;
}

const epochOf = (t: number | null, { now, uptime }: Clock): number | null =>
	t === null || uptime === null ? null : now - Math.round((uptime - t) * 1000);

export const startedAt = (a: HookArgs, clock: Clock): number =>
	epochOf(numberOr(a.t0), clock) ?? clock.now;

export function buildHookRow(
	a: HookArgs,
	spool: Spool,
	context: HookContext,
	clock: Clock,
): { dir: string; row: HookRow } {
	const t0 = numberOr(a.t0);
	const t1 = numberOr(a.t1);
	const startMs = epochOf(t0, clock);
	const marks = spool
		.filter((l) => l[0] === "m" && numberOr(l[2]) !== null)
		.map((l) => ({ name: l[1] ?? "", at: Number(l[2]) }));
	const files = spool.find((l) => l[0] === "f")?.[1];
	const exit = Number(a.exit || 0);
	return {
		dir: context.dir,
		row: {
			kind: "hook",
			start: startMs === null ? null : new Date(startMs).toISOString(),
			end: new Date(epochOf(t1, clock) ?? clock.now).toISOString(),
			wall_ms: t0 === null || t1 === null ? null : Math.round((t1 - t0) * 1000),
			...context.fields,
			route: (a.route ||
				(context.merging ? "hand-merge" : "git-commit")) as HookRoute,
			gate_set: (a.gates || "all") as HookRow["gate_set"],
			run_id: a.runId || null,
			ms: segments(marks, t0, t1),
			rows_ms: Object.fromEntries(
				spool.filter((l) => l[0] === "r").map((l) => [l[1], Number(l[2])]),
			),
			exit,
			...verdictOf(spool, exit),
			files: files === undefined ? null : Number(files),
			load1: numberOr(a.load),
			working_sessions: context.working_sessions,
		},
	};
}
