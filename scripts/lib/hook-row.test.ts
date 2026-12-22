import { describe, expect, it } from "vitest";
import type { HookContext } from "./commit-run-fields.mts";
import { buildHookRow, contextIn, parseSpool, startedAt } from "./hook-row.mts";

const CONTEXT: HookContext = {
	dir: "/runs",
	fields: {
		repo: "r",
		worktree: "/w",
		ticket: 8054,
		session_id: "s",
		pin: "v1",
	},
	merging: false,
	working_sessions: 3,
};
const CLOCK = { now: Date.UTC(2026, 11, 15, 12), uptime: 1010 };
const ARGS = {
	exit: "0",
	gates: "all",
	route: "",
	runId: "",
	t0: "1000.00",
	t1: "1001.50",
	load: "4.2",
};
const spoolOf = (...lines: string[][]) =>
	parseSpool(
		[["c", JSON.stringify(CONTEXT)], ...lines]
			.map((l) => l.join("\t"))
			.join("\n"),
	);
const built = (args: Partial<typeof ARGS>, spool: string[][]) =>
	buildHookRow({ ...ARGS, ...args }, spool, contextIn(spool) ?? CONTEXT, CLOCK);

describe("buildHookRow", () => {
	it("times each segment to the next mark, the time before the first as glue, summing to the wall", () => {
		const { dir, row } = built(
			{},
			spoolOf(
				["m", "branch", "1000.10"],
				["m", "dispatcher", "1000.20"],
				["f", "4"],
				["r", "a-row", "700", "0", "gate"],
				["r", "b-row", "300", "1", "warn"],
				["m", "glue", "1001.30"],
				["m", "eslint", "1001.40"],
				["m", "glue", "1001.45"],
			),
		);

		expect(dir).toBe("/runs");
		expect(row).toEqual({
			kind: "hook",
			start: "2026-12-15T11:59:50.000Z",
			end: "2026-12-15T11:59:51.500Z",
			wall_ms: 1500,
			...CONTEXT.fields,
			route: "git-commit",
			gate_set: "all",
			run_id: null,
			ms: { glue: 250, branch: 100, dispatcher: 1100, eslint: 50 },
			rows_ms: { "a-row": 700, "b-row": 300 },
			exit: 0,
			outcome: "passed",
			refusing_hook: null,
			refusing_row: null,
			fault_count: 1,
			files: 4,
			load1: 4.2,
			working_sessions: 3,
		});
		const ms = Object.values(row.ms ?? {});
		expect(ms.reduce((a, b) => a + b, 0)).toBe(row.wall_ms);
	});

	it("names the dispatcher and its first gate row that exited non-zero where the dispatcher refused", () => {
		const { row } = built(
			{ exit: "1", route: "commit-paths", runId: "u1" },
			spoolOf(
				["m", "dispatcher", "1000.10"],
				["r", "warned", "5", "1", "warn"],
				["r", "refused", "9", "1", "gate"],
				["x", "dispatcher"],
			),
		);

		expect(row).toMatchObject({
			route: "commit-paths",
			run_id: "u1",
			outcome: "refused",
			refusing_hook: "dispatcher",
			refusing_row: "refused",
			fault_count: 2,
		});
	});

	it("names the shell gate that refused, and pre-commit.local's, as the refusing row", () => {
		const shell = built(
			{ exit: "1" },
			spoolOf(
				["m", "dispatcher", "1000.10"],
				["r", "a-row", "5", "0", "gate"],
				["m", "glue", "1000.20"],
				["m", "eslint", "1000.30"],
				["x", "eslint"],
				["m", "glue", "1000.40"],
			),
		).row;
		const local = built(
			{ exit: "3" },
			spoolOf(["m", "local", "1000.30"], ["x", "local"]),
		).row;

		expect(shell).toMatchObject({
			refusing_hook: "pre-commit",
			refusing_row: "eslint",
			fault_count: 1,
		});
		expect(local).toMatchObject({
			exit: 3,
			refusing_hook: "pre-commit.local",
			refusing_row: "local",
		});
	});

	it("names the first refusal and counts every one after it", () => {
		const rowsFirst = built(
			{ exit: "1" },
			spoolOf(
				["m", "dispatcher", "1000.10"],
				["r", "a-row", "5", "1", "gate"],
				["r", "b-row", "5", "2", "gate"],
				["x", "dispatcher"],
				["m", "eslint", "1000.30"],
				["x", "eslint"],
				["m", "local", "1000.40"],
				["x", "local"],
			),
		).row;

		expect(rowsFirst).toMatchObject({
			refusing_hook: "dispatcher",
			refusing_row: "a-row",
			fault_count: 4,
		});
	});

	it("calls a run a signal ended killed, never refused, naming where it stopped", () => {
		const { row } = built(
			{ exit: "143" },
			spoolOf(["m", "test-gate", "1000.30"], ["x", "test-gate"]),
		);

		expect(row).toMatchObject({
			outcome: "killed",
			refusing_row: "test-gate",
		});
	});

	it("calls an exit above 128 that names no signal refused, never killed", () => {
		const { row } = built(
			{ exit: "200" },
			spoolOf(["m", "test-gate", "1000.30"]),
		);

		expect(row).toMatchObject({ outcome: "refused" });
	});

	it("calls a run its time budget stopped killed, never refused", () => {
		const { row } = built(
			{ exit: "124" },
			spoolOf(["m", "dispatcher", "1000.30"], ["x", "dispatcher"]),
		);

		expect(row).toMatchObject({
			outcome: "killed",
			refusing_hook: "dispatcher",
		});
	});

	it("takes no context from a spool the dispatcher never wrote to, and calls a merge in progress hand-merge", () => {
		const spool = parseSpool("m\tbranch\t1000.10\nx\tbranch\n");
		const { row } = buildHookRow(
			{ ...ARGS, exit: "1", gates: "merge" },
			spool,
			{ ...CONTEXT, merging: true },
			CLOCK,
		);

		expect(contextIn(spool)).toBeNull();
		expect(contextIn(parseSpool("c\tnot json\n"))).toBeNull();
		expect(startedAt(ARGS, CLOCK)).toBe(CLOCK.now - 10_000);
		expect(row).toMatchObject({
			route: "hand-merge",
			gate_set: "merge",
			refusing_row: "branch",
			files: null,
		});
	});

	it("writes the row untimed on a host with no uptime clock", () => {
		const spool = spoolOf();
		const { row } = buildHookRow({ ...ARGS, t0: "", t1: "" }, spool, CONTEXT, {
			now: CLOCK.now,
			uptime: null,
		});

		expect(row).toMatchObject({
			start: null,
			end: new Date(CLOCK.now).toISOString(),
			wall_ms: null,
			ms: null,
		});
	});
});
