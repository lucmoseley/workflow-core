// @vitest-environment node

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	buildFixtureRoot,
	cli,
	SCRIPT,
	tempDir,
	text,
} from "./lib/lost-deny-rates-testkit.ts";
import { runInProcess } from "./lib/run-in-process.js";

describe("--union — the nameless records' deduped base (mantahostels#3372)", () => {
	const unionSettings = {
		hooks: {
			PostToolUse: [
				{ matcher: "Bash|Read", hooks: [{ command: "scripts/warner.sh" }] },
				{
					matcher: "Bash",
					hooks: [
						{ command: "scripts/denier.sh", if: "Bash(gh *)" },
						{ command: "scripts/other.sh" },
					],
				},
			],
		},
	};

	function buildCall(id: string, name: string, command = "") {
		return {
			type: "assistant",
			timestamp: "2026-09-01T00:00:00.000Z",
			message: {
				content: [{ type: "tool_use", id, name, input: { command } }],
			},
		};
	}

	function buildNameless(
		toolUseID: string | null,
		hookName: string | null = "PostToolUse:Bash",
	) {
		return {
			type: "user",
			timestamp: "2026-09-01T00:00:00.000Z",
			attachment: {
				type: "hook_non_blocking_error",
				hookEvent: "PostToolUse",
				...(hookName === null ? {} : { hookName }),
				...(toolUseID ? { toolUseID } : {}),
			},
		};
	}

	interface UnionRow {
		calls: number;
		blocks: number;
		records: number;
		failedCalls: number;
		inUnion: number;
		outside: number;
		failurePct: number | null;
	}
	interface Union {
		rows: Array<UnionRow & { tool: string }>;
		total: UnionRow;
	}

	const unionRoot = buildFixtureRoot(unionSettings);

	function unionRun(records: unknown[]) {
		const r = cli(
			unionRoot,
			records,
			"--event",
			"PostToolUse",
			"--union",
			"--json",
		);
		expect(r.status).toBe(0);
		return r.json() as {
			rows: Array<{ population: number | null }>;
			union: Union;
		};
	}
	const unionOf = (records: unknown[]) => unionRun(records).union;

	it("counts a call routed to three guards once, where the per-guard sum counts it three times", () => {
		const out = unionRun([buildCall("b1", "Bash", "gh issue view 1")]);
		const summed = out.rows.reduce((n, r) => n + (r.population ?? 0), 0);
		expect(summed).toBe(3);
		expect(out.union.total.calls).toBe(1);
	});

	const buildIdless = (uuid: unknown) => ({
		type: "assistant",
		uuid,
		message: {
			content: [{ type: "tool_use", name: "Bash", input: { command: "" } }],
		},
	});

	it("keys an id-less block off its line's uuid, one call per uuid", () => {
		expect(unionOf([buildIdless("u1"), buildIdless("u2")]).total.calls).toBe(2);
		expect(unionOf([buildIdless("u1"), buildIdless("u1")]).total).toMatchObject(
			{
				calls: 1,
				blocks: 2,
			},
		);
	});

	it("keys an id-less block off a non-string uuid without throwing — #3619", () => {
		const u = unionOf([buildIdless({ toString: 1 })]);
		expect(u.total).toMatchObject({ calls: 1, blocks: 1 });
	});

	it("dedupes a block written twice under one id, and says so in the block count", () => {
		const u = unionOf([buildCall("b1", "Bash"), buildCall("b1", "Bash")]);
		expect(u.total).toMatchObject({ calls: 1, blocks: 2 });
	});

	it("splits the base by tool and leaves an unrouted tool out of it", () => {
		const u = unionOf([
			buildCall("b1", "Bash"),
			buildCall("r1", "Read"),
			buildCall("w1", "Write"),
		]);
		expect(u.rows.map((r) => [r.tool, r.calls])).toEqual([
			["Bash", 1],
			["Read", 1],
		]);
		expect(u.total.calls).toBe(2);
	});

	it("prices a nameless record against its own tool's calls, not every tool's", () => {
		const u = unionOf([
			buildCall("b1", "Bash"),
			buildCall("b2", "Bash"),
			buildCall("r1", "Read"),
			buildCall("r2", "Read"),
			buildNameless("b1"),
		]);
		expect(u.rows.find((r) => r.tool === "Bash")).toMatchObject({
			records: 1,
			failedCalls: 1,
			inUnion: 1,
			outside: 0,
			failurePct: 50,
		});
		expect(u.total.failurePct).toBe(25);
	});

	it("counts two records on one call as two records and one failed call", () => {
		const u = unionOf([
			buildCall("b1", "Bash"),
			buildNameless("b1"),
			buildNameless("b1"),
		]);
		expect(u.total).toMatchObject({ records: 2, failedCalls: 1, inUnion: 1 });
	});

	it("leaves a record naming a registered guard out — that bucket has its own base", () => {
		const named = buildNameless("b1");
		const u = unionOf([
			buildCall("b1", "Bash"),
			{
				...named,
				attachment: { ...named.attachment, command: "bash scripts/warner.sh" },
			},
		]);
		expect(u.total.records).toBe(0);
	});

	it("keeps a record whose call no registered guard routes out of the rate, not just its own row's", () => {
		const records = [
			buildCall("b1", "Bash"),
			buildCall("w1", "Write"),
			buildNameless("w1", "PostToolUse:Write"),
		];
		const u = unionOf(records);
		expect(u.rows.find((r) => r.tool === "Write")).toMatchObject({
			records: 1,
			failedCalls: 1,
			inUnion: 0,
			outside: 1,
			calls: 0,
			failurePct: null,
		});
		expect(u.total).toMatchObject({ calls: 1, outside: 1, failurePct: 0 });
		const printed = cli(
			unionRoot,
			records,
			"--event",
			"PostToolUse",
			"--union",
		);
		expect(printed.status).toBe(0);
		expect(printed.stdout).toContain("1 record(s) are outside the base");
	});

	it("puts a record with no call id outside the base, since nothing can place it inside", () => {
		const u = unionOf([buildCall("b1", "Bash"), buildNameless(null)]);
		expect(u.total).toMatchObject({
			records: 1,
			failedCalls: 0,
			outside: 1,
			failurePct: 0,
		});
	});

	it("reads the tool off hookName, and says when it names none", () => {
		const u = unionOf([
			buildCall("b1", "Bash"),
			buildNameless("b1", "PostToolUse:Bash"),
			buildNameless("x1", "PreToolUse:Bash"),
			buildNameless("x2", "PostToolUse:"),
			buildNameless("x3", null),
		]);
		expect(u.rows.map((r) => [r.tool, r.records])).toEqual([
			["(no tool)", 3],
			["Bash", 1],
		]);
	});

	it("takes nothing unless asked", () => {
		const records = [buildCall("b1", "Bash"), buildNameless("b1")];
		const r = cli(unionRoot, records, "--event", "PostToolUse", "--json");
		expect(r.status).toBe(0);
		expect(r.json().union).toBeUndefined();
		expect(text(unionRoot, records, "--event", "PostToolUse")).not.toContain(
			"UNION",
		);
	});

	it("reports the union under --json and in text only with --union", () => {
		const dir = tempDir("ldr-union-");
		writeFileSync(
			join(dir, "t.jsonl"),
			`${JSON.stringify(buildNameless("b9"))}\n`,
		);
		const base = ["--dir", dir, "--event", "PostToolUse"];
		const plain = runInProcess(SCRIPT, [...base, "--json"]);
		expect(plain.status).toBe(0);
		expect(JSON.parse(plain.stdout).union).toBeUndefined();
		const asked = runInProcess(SCRIPT, [...base, "--json", "--union"]);
		expect(asked.status).toBe(0);
		expect(JSON.parse(asked.stdout).union.total).toMatchObject({
			records: 1,
			calls: 0,
			failurePct: null,
		});
		const printed = runInProcess(SCRIPT, [...base, "--union"]);
		expect(printed.status).toBe(0);
		expect(printed.stdout).toContain(
			"UNION — PostToolUse failure records naming no guard",
		);
	});

	it("refuses --union on a scope that unions only part of the event's guards, offering --scope all as the way out", () => {
		const dir = tempDir("ldr-union-scope-");
		const refused = runInProcess(SCRIPT, ["--dir", dir, "--union"]);
		expect(refused.status).toBe(2);
		expect(refused.stderr).toContain("--union needs --scope all");
		expect(
			runInProcess(SCRIPT, ["--dir", dir, "--union", "--scope", "all"]).status,
		).toBe(0);
	});
});
