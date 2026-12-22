// @vitest-environment node
// full-sweep-only: #6064

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
// code-edges loads: ../self-plugin/hooks/hooks.json
// code-edges loads: ../hooks/hooks.json
// code-edges loads: ../.claude/settings.json
// code-edges loads: ./guard-fire-needles.json
import {
	corpus,
	run,
	setUpFireCorpus,
} from "./lib/count-guard-fires-testkit.ts";

describe("the CLI, run as a command", () => {
	setUpFireCorpus();

	describe("the --since window", () => {
		const withDenyAt = (name: string, ts: string | null) =>
			fs.writeFileSync(
				path.join(corpus, name),
				`${JSON.stringify({
					type: "user",
					uuid: name,
					...(ts ? { timestamp: ts } : {}),
					message: {
						content: [
							{
								type: "tool_result",
								is_error: true,
								content:
									'This commit form sweeps in every dirty tracked file: git commit -am "wip"',
							},
						],
					},
				})}\n`,
			);

		it("keeps a fire on or after the boundary and drops one before it", () => {
			withDenyAt("before.jsonl", "2026-08-17T13:00:00.000Z");
			withDenyAt("edge.jsonl", "2026-08-22T00:00:00.000Z");
			withDenyAt("after.jsonl", "2026-09-01T00:00:00.000Z");
			const { out, code } = run(["--dir", corpus, "--since", "2026-08-22"]);
			expect(code).toBe(0);
			expect(out).toContain("2         2  2026-09-01  guard-dispatch.js");
		});

		it("prints the resolved window as UTC instants (#7554)", () => {
			const { out, code } = run(
				["--dir", corpus, "--since", "2026-08-22"],
				undefined,
				{ WFC_NOW: "2026-09-10T08:00:00+08:00" },
			);
			expect(code).toBe(0);
			expect(out).toContain(
				"WINDOW  from 2026-08-22T00:00:00.000Z to 2026-09-10T00:00:00.000Z, half-open — every fire and mention outside it is excluded.",
			);
		});

		it("excludes an undated fire from the window and reports it, not as a zero", () => {
			withDenyAt("undated.jsonl", null);
			const { out, code } = run(["--dir", corpus, "--since", "2026-08-22"]);
			expect(code).toBe(0);
			expect(out).toContain("FIRED (0)");
			expect(out).toContain("0  guard-dispatch.js");
			expect(out).toContain(
				"1 fire(s) carry no timestamp and cannot be placed in or out of the",
			);
		});

		it("names which subject the undated fire belongs to, not just a corpus-wide count", () => {
			withDenyAt("undated.jsonl", null);
			const { out } = run(["--dir", corpus, "--since", "2026-08-22"]);
			expect(out).toContain(
				"0  guard-dispatch.js  [PreToolUse:Bash|Write|Edit|NotebookEdit|Skill|Read|Glob|ListAgents|Agent|Task, PostToolUse:Bash|Read|Write|Edit|NotebookEdit|WebFetch|WebSearch]  (1 undated fire(s) excluded)",
			);
		});

		it("applies the same window to --mentions", () => {
			fs.writeFileSync(
				path.join(corpus, "mention-old.jsonl"),
				`${JSON.stringify({
					type: "user",
					uuid: "old",
					timestamp: "2026-08-17T13:00:00.000Z",
					toolUseResult: {
						stdout:
							"return 'This commit form sweeps in every dirty tracked file' + why;",
					},
				})}\n`,
			);
			fs.writeFileSync(
				path.join(corpus, "mention-new.jsonl"),
				`${JSON.stringify({
					type: "user",
					uuid: "new",
					timestamp: "2026-09-01T00:00:00.000Z",
					toolUseResult: {
						stdout:
							"return 'This commit form sweeps in every dirty tracked file' + why;",
					},
				})}\n`,
			);
			const { out } = run([
				"--dir",
				corpus,
				"--mentions",
				"--since",
				"2026-08-22",
			]);
			expect(out).toContain(
				"guard-dispatch.js  [PreToolUse:Bash|Write|Edit|NotebookEdit|Skill|Read|Glob|ListAgents|Agent|Task, PostToolUse:Bash|Read|Write|Edit|NotebookEdit|WebFetch|WebSearch]  (1 mention(s))",
			);
		});

		it("excludes an undated mention from the window and reports it under --mentions", () => {
			fs.writeFileSync(
				path.join(corpus, "mention-undated.jsonl"),
				`${JSON.stringify({
					type: "user",
					uuid: "undated",
					toolUseResult: {
						stdout:
							"return 'This commit form sweeps in every dirty tracked file' + why;",
					},
				})}\n`,
			);
			const { out } = run([
				"--dir",
				corpus,
				"--mentions",
				"--since",
				"2026-08-22",
			]);
			expect(out).not.toContain("(1 mention(s))");
			expect(out).toContain(
				"1 mention(s) carry no timestamp and are excluded the same way.",
			);
		});

		it("carries the window and the undated counts in --json", () => {
			withDenyAt("undated.jsonl", null);
			withDenyAt("dated.jsonl", "2026-09-01T00:00:00.000Z");
			const { out, code } = run([
				"--dir",
				corpus,
				"--since",
				"2026-08-22",
				"--json",
			]);
			expect(code).toBe(0);
			const parsed = JSON.parse(out);
			expect(parsed.corpus).toMatchObject({
				since: "2026-08-22T00:00:00.000Z",
				until: expect.stringMatching(/^\d{4}-\d\d-\d\dT[\d:.]+Z$/),
				undatedFires: 1,
				undatedMentions: 0,
			});
			const dispatch = parsed.guards.find(
				(g: { key: string }) => g.key === "guard-dispatch.js",
			);
			expect(dispatch).toMatchObject({ total: 1 });
		});

		it("refuses a --since with nothing after it", () => {
			const { err, code } = run(["--dir", corpus, "--since"]);
			expect(code).toBe(2);
			expect(err).toContain("--since needs a value");
		});

		it("refuses a spelling outside the shared grammar with the shared text", () => {
			const { err, code } = run([
				"--dir",
				corpus,
				"--since",
				"2026-08-22 12:00:00",
			]);
			expect(code).toBe(2);
			expect(err).toContain("--since takes an RFC 3339 time with its offset");
		});

		it("refuses a zoneless time rather than reading it as local", () => {
			const { err, code } = run([
				"--dir",
				corpus,
				"--since",
				"2026-08-22T00:00:00",
			]);
			expect(code).toBe(2);
			expect(err).toContain("--since takes an RFC 3339 time with its offset");
		});

		it("converts a +08:00 bound to its UTC instant and compares corpus timestamps as instants", () => {
			withDenyAt("before.jsonl", "2026-08-21T15:59:59.999Z");
			withDenyAt("edge.jsonl", "2026-08-21T16:00:00.000Z");
			withDenyAt("after.jsonl", "2026-08-21T17:00:00Z");
			const { out, code } = run([
				"--dir",
				corpus,
				"--since",
				"2026-08-22T00:00:00+08:00",
				"--json",
			]);
			expect(code).toBe(0);
			const parsed = JSON.parse(out);
			expect(parsed.corpus.since).toBe("2026-08-21T16:00:00.000Z");
			const dispatch = parsed.guards.find(
				(g: { key: string }) => g.key === "guard-dispatch.js",
			);
			expect(dispatch).toMatchObject({ total: 2 });
		});

		it("accepts <N>d as N days before now", () => {
			withDenyAt("dated.jsonl", "2026-09-01T00:00:00.000Z");
			const { out, code } = run(
				["--dir", corpus, "--since", "30d", "--json"],
				undefined,
				{ WFC_NOW: "2026-09-10T00:00:00Z" },
			);
			expect(code).toBe(0);
			expect(JSON.parse(out).corpus.since).toBe("2026-08-11T00:00:00.000Z");
		});
	});
});
