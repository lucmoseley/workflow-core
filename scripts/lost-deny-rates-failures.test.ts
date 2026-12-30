// @vitest-environment node

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	buildFixtureRoot,
	cli,
	corpusDir,
	reportAt,
	SCRIPT,
	tempDir,
	text,
} from "./lib/lost-deny-rates-testkit.ts";
import { runInProcess } from "./lib/run-in-process.js";
import { buildToolCall } from "./lib/transcript-testkit.ts";

describe("--event PostToolUse (mantahostels#3356)", () => {
	const gh = {
		matcher: "Bash",
		hooks: [{ command: "scripts/warner.sh", if: "Bash(gh *)" }],
	};
	const postRoot = buildFixtureRoot({ hooks: { PostToolUse: [gh] } }, {});

	function buildPostLost(guard: string, toolUseID: string) {
		return {
			type: "user",
			timestamp: "2026-09-01T00:00:00.000Z",
			attachment: {
				type: "hook_non_blocking_error",
				hookEvent: "PostToolUse",
				command: `bash scripts/${guard}`,
				toolUseID,
			},
		};
	}

	it("counts a PostToolUse loss the PreToolUse run ignores", () => {
		const root = buildFixtureRoot(
			{ hooks: { PreToolUse: [gh], PostToolUse: [gh] } },
			{},
		);
		const records = [buildPostLost("warner.sh", "tu1")];
		expect(
			reportAt(root, records, "--event", "PostToolUse").row("warner.sh").lost,
		).toBe(1);
		const pre = reportAt(root, records, "--scope", "all");
		expect(pre.row("warner.sh").lost).toBe(0);
		expect(pre.corpus.lostCalls).toBe(0);
	});

	it("counts the population off tool_use blocks exactly as PreToolUse does", () => {
		const { row } = reportAt(
			postRoot,
			[
				{
					type: "assistant",
					timestamp: "2026-09-01T00:00:00.000Z",
					message: {
						content: [
							{
								type: "tool_use",
								name: "Bash",
								input: { command: "gh issue view 1" },
							},
							{
								type: "tool_use",
								name: "Bash",
								input: { command: "git status" },
							},
						],
					},
				},
			],
			"--event",
			"PostToolUse",
		);
		expect(row("warner.sh").population).toBe(1);
	});

	it("reports every row as unable to deny, so the escaped total is zero not missing", () => {
		const { rows } = reportAt(postRoot, [], "--event", "PostToolUse");
		expect(rows.length).toBeGreaterThan(0);
		expect(rows.every((r) => r.cannotDeny)).toBe(true);
		expect(rows.every((r) => r.expected === null)).toBe(true);
		const out = text(postRoot, [], "--event", "PostToolUse");
		expect(out).toContain("TOTAL expected escaped denies: 0.00");
		expect(out).not.toContain("have NO RATE");
	});
});

describe("the --failures split (mantahostels#3356)", () => {
	const root = buildFixtureRoot({
		hooks: {
			PreToolUse: [
				{
					matcher: "Bash",
					hooks: [
						{ command: "scripts/denier.sh" },
						{ command: "scripts/warner.sh" },
					],
				},
			],
			PostToolUse: [
				{ matcher: "Bash", hooks: [{ command: "scripts/post.sh" }] },
			],
		},
	});

	const buildFailure = (attachment: Record<string, unknown>) => ({
		type: "user",
		timestamp: "2026-09-01T00:00:00.000Z",
		attachment: { type: "hook_cancelled", ...attachment },
	});

	function buckets(attachments: Record<string, unknown>[]) {
		const r = cli(root, attachments.map(buildFailure), "--json", "--failures");
		expect(r.status).toBe(0);
		return Object.fromEntries(
			r
				.json()
				.failures.rows.map((row: { bucket: string; records: number }) => [
					row.bucket,
					row.records,
				]),
		);
	}

	it("sorts a PreToolUse record by whether its guard can deny", () => {
		const a = { hookEvent: "PreToolUse", toolUseID: "tu1" };
		expect(
			buckets([
				{ ...a, command: "bash scripts/denier.sh" },
				{ ...a, command: "bash scripts/warner.sh" },
			]),
		).toEqual({ "PreToolUse, deny-capable": 1, "PreToolUse, non-deny": 1 });
	});

	it("calls a guard no PreToolUse registration mentions unregistered", () => {
		expect(
			buckets([
				{
					hookEvent: "PreToolUse",
					toolUseID: "tu1",
					command: "bash scripts/stranger.sh",
				},
			]),
		).toEqual({ "PreToolUse, unregistered": 1 });
	});

	it("calls a record with no guard name or no call id unattributed", () => {
		expect(
			buckets([
				{ hookEvent: "PreToolUse", toolUseID: "tu1" },
				{ hookEvent: "PreToolUse", command: "bash scripts/denier.sh" },
			]),
		).toEqual({ "PreToolUse, unattributed": 2 });
	});

	it("splits PostToolUse too, rather than crediting the bare event", () => {
		const a = { hookEvent: "PostToolUse", toolUseID: "tu1" };
		expect(
			buckets([
				{ ...a, command: "bash scripts/post.sh" },
				a,
				{ ...a, command: "bash scripts/stranger.sh" },
			]),
		).toEqual({
			"PostToolUse, guard named": 1,
			"PostToolUse, unattributed": 1,
			"PostToolUse, unregistered": 1,
		});
	});

	it("leaves an event that fires on no tool call as its bare name", () => {
		expect(buckets([{ hookEvent: "Stop" }, {}])).toEqual({
			Stop: 1,
			"(no event)": 1,
		});
	});

	const censusRows: [number, Record<string, unknown>][] = [
		[60, { hookEvent: "SessionStart" }],
		[20, { hookEvent: "PreToolUse", command: "bash scripts/denier.sh" }],
		[10, { hookEvent: "PostToolUse", command: "bash scripts/post.sh" }],
		[5, { hookEvent: "PostToolUse" }],
		[5, { hookEvent: "Stop" }],
		[5, { hookEvent: "PreToolUse" }],
	];
	const census = () =>
		censusRows.flatMap(([n, a], k) =>
			Array.from({ length: n }, (_, i) =>
				buildFailure(
					a.hookEvent === "PreToolUse" || a.hookEvent === "PostToolUse"
						? { ...a, toolUseID: `tu${k}-${i}` }
						: a,
				),
			),
		);

	it("counts only the buckets a landed run gave a true denominator", () => {
		const r = cli(root, census(), "--json", "--failures");
		expect(r.status).toBe(0);
		expect(r.json().failures).toMatchObject({
			total: 105,
			covered: 35,
			pct: (35 / 105) * 100,
		});
	});

	it("prints the same figure it computes", () => {
		const r = cli(root, census(), "--failures");
		expect(r.status).toBe(0);
		expect(r.stdout).toContain(
			"SHARE on a true tool-call denominator: 33.3% (35 of 105)",
		);
		expect(r.stdout).toContain("#3356");
	});

	it("names no denominator for a bucket no run has landed", () => {
		const records = Array.from({ length: 4 }, () =>
			buildFailure({ hookEvent: "UserPromptSubmit" }),
		);
		const { failures } = cli(root, records, "--json", "--failures").json();
		expect(failures).toMatchObject({ covered: 0, pct: 0 });
		expect(failures.rows).toEqual([
			{ bucket: "UserPromptSubmit", records: 4, pct: 100, ticket: null },
		]);
	});

	it("calls a share of nothing unknown, never zero", () => {
		expect(
			cli(root, [], "--json", "--failures").json().failures.pct,
		).toBeNull();
		expect(cli(root, [], "--failures").stdout).toContain(
			"SHARE on a true tool-call denominator: —% (0 of 0)",
		);
	});
});

describe("main — --event and --failures (mantahostels#3356)", () => {
	function run(...args: string[]) {
		const r = runInProcess(SCRIPT, args);
		return { ...r, json: () => JSON.parse(r.stdout) };
	}

	it("refuses a --event with nothing after it", () => {
		const { status, stderr } = run("--dir", corpusDir, "--event");
		expect(status).toBe(2);
		expect(stderr).toContain("--event needs a value");
	});

	it("refuses an event that fires on no tool call, naming it beside the events it accepts", () => {
		const { status, stderr } = run("--dir", corpusDir, "--event", "Stop");
		expect(status).toBe(2);
		expect(stderr).toContain("--event Stop is not one of");
		expect(stderr).toContain("has no tool-call denominator at any scope");
	});

	it("refuses a deny scope on PostToolUse rather than printing an empty table", () => {
		const { status, stderr } = run(
			"--dir",
			corpusDir,
			"--event",
			"PostToolUse",
			"--scope",
			"deny",
		);
		expect(status).toBe(2);
		expect(stderr).toContain("is meaningless with --event PostToolUse");
	});

	it("takes `all` where --event PostToolUse names no scope of its own", () => {
		const { status, json } = run(
			"--dir",
			corpusDir,
			"--event",
			"PostToolUse",
			"--json",
		);
		expect(status).toBe(0);
		expect(json().corpus.scope).toBe("all");
		expect(json().corpus.event).toBe("PostToolUse");
	});

	it("reports no failure census unless --failures asks for one", () => {
		const empty = tempDir("ldr-no-failures-");
		expect(run("--dir", empty, "--json").json().failures).toBeUndefined();
		expect(
			run("--dir", empty, "--json", "--failures").json().failures,
		).toMatchObject({ total: 0, covered: 0, pct: null });
	});

	it("counts the whole failure population, not the scope's share of it", () => {
		const dir = tempDir("ldr-failures-");
		writeFileSync(
			join(dir, "t.jsonl"),
			`${[
				{
					type: "user",
					timestamp: "2026-09-01T00:00:00.000Z",
					attachment: { type: "hook_cancelled", hookEvent: "SessionStart" },
				},
				{
					type: "user",
					timestamp: "2026-09-01T00:00:00.000Z",
					attachment: {
						type: "hook_cancelled",
						hookEvent: "PostToolUse",
						command: "node scripts/guard-dispatch.js",
						toolUseID: "tu1",
					},
				},
			]
				.map((r) => JSON.stringify(r))
				.join("\n")}\n`,
		);
		const { failures } = run("--dir", dir, "--json", "--failures").json();
		expect(
			Object.fromEntries(
				failures.rows.map((r: { bucket: string; records: number }) => [
					r.bucket,
					r.records,
				]),
			),
		).toEqual({ SessionStart: 1, "PostToolUse, guard named": 1 });
	});

	it("reconciles the census's attributed bucket with the table's own losses", () => {
		const dir = tempDir("ldr-reconcile-");
		const buildPost = (command: string | null, toolUseID: string | null) => ({
			type: "user",
			timestamp: "2026-09-01T00:00:00.000Z",
			attachment: {
				type: "hook_cancelled",
				hookEvent: "PostToolUse",
				...(command ? { command } : {}),
				...(toolUseID ? { toolUseID } : {}),
			},
		});
		const fetch = (id: string) =>
			buildToolCall("WebFetch", { url: "https://example.com" }, id);
		writeFileSync(
			join(dir, "t.jsonl"),
			`${[
				fetch("tu1"),
				fetch("tu2"),
				buildPost("node scripts/guard-dispatch.js", "tu1"),
				buildPost("node scripts/guard-dispatch.js", "tu2"),
				buildPost(null, "tu3"),
				buildPost("bash scripts/nowhere.sh", "tu4"),
			]
				.map((r) => JSON.stringify(r))
				.join("\n")}\n`,
		);
		const out = run(
			"--dir",
			dir,
			"--event",
			"PostToolUse",
			"--json",
			"--failures",
		).json();
		const losses = out.rows
			.map((r: { lost: number }) => r.lost)
			.filter((n: number) => n > 0);
		const named = out.failures.rows.find(
			(r: { bucket: string }) => r.bucket === "PostToolUse, guard named",
		);
		expect(named.records).toBe(2);
		expect(new Set(losses)).toEqual(new Set([named.records]));
		expect(out.failures.covered).toBe(3);
	});

	it("prints the census in text mode too, not only under --json", () => {
		const dir = tempDir("ldr-text-failures-");
		writeFileSync(
			join(dir, "t.jsonl"),
			`${JSON.stringify({
				type: "user",
				timestamp: "2026-09-01T00:00:00.000Z",
				attachment: { type: "hook_cancelled", hookEvent: "Stop" },
			})}\n`,
		);
		const { status, stdout } = runInProcess(SCRIPT, [
			"--dir",
			dir,
			"--failures",
		]);
		expect(status).toBe(0);
		expect(stdout).toContain("HOOK FAILURES on this sweep: 1 record(s)");
		expect(stdout).toContain(
			"SHARE on a true tool-call denominator: 0.0% (0 of 1)",
		);
	});
});
