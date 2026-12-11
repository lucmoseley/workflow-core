// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runInProcess } from "./lib/run-in-process.js";

const SCRIPT = path.join(__dirname, "measure-bundle-cost.js");

let corpus: string;

beforeEach(() => {
	corpus = fs.mkdtempSync(path.join(os.tmpdir(), "wfc-bundle-cost-"));
});

afterEach(() => {
	fs.rmSync(corpus, { recursive: true, force: true });
});

let seq = 0;

const session = (usage: Record<string, unknown>) => {
	const id = `sess-${++seq}`;
	const at = "2026-10-01T00:00:00Z";
	const lines = [
		{ type: "user", timestamp: at, message: { role: "user", content: "go" } },
		{
			type: "assistant",
			timestamp: at,
			message: {
				id: `${id}-msg`,
				usage: { input_tokens: 0, output_tokens: 0, ...usage },
				content: [
					{
						type: "tool_use",
						name: "Bash",
						input: { command: "gh issue close 12" },
					},
				],
			},
		},
	];
	fs.writeFileSync(
		path.join(corpus, `${id}.jsonl`),
		`${lines.map((l) => JSON.stringify(l)).join("\n")}\n`,
	);
};

const run = (args: string[]) =>
	runInProcess(SCRIPT, args, {
		env: { ...process.env, WFC_TRANSCRIPT_DIR: corpus },
	});

const soloRow = (stdout: string) =>
	stdout.split("\n").find((l) => /^1\s+\d+\s+\$/.test(l)) ?? "";

describe("pricing each cache write at its own TTL (#1203)", () => {
	it("prices a 1-hour write at 2x fresh input", () => {
		session({
			cache_creation_input_tokens: 1_000_000,
			cache_creation: { ephemeral_1h_input_tokens: 1_000_000 },
		});

		const r = run(["--since", "2026-09-01"]);
		expect(r.status).toBe(0);
		expect(soloRow(r.stdout)).toContain("$30.00");
	});

	it("prices a write the split does not cover at the 5-minute 1.25x", () => {
		session({ cache_creation_input_tokens: 1_000_000 });

		const r = run(["--since", "2026-09-01"]);
		expect(r.status).toBe(0);
		expect(soloRow(r.stdout)).toContain("$18.75");
	});
});

describe("a mid-day --since (#7554)", () => {
	it.each([
		["2026-09-30T12:00:00+08:00", 0],
		["2026-10-01T00:00:00Z", 0],
		["2026-10-01T00:00:00.001Z", 1],
	])(
		"from %s exits %i on a session opened at 2026-10-01T00:00:00Z",
		(since, status) => {
			session({ cache_creation_input_tokens: 1_000_000 });
			expect(run(["--since", since]).status).toBe(status);
		},
	);
});

describe("the resolved window (#7554)", () => {
	it("prints both bounds as UTC instants", () => {
		session({ cache_creation_input_tokens: 1_000_000 });
		const r = runInProcess(SCRIPT, ["--since", "2026-09-01"], {
			env: {
				...process.env,
				WFC_TRANSCRIPT_DIR: corpus,
				WFC_NOW: "2026-12-08T09:00:00+08:00",
			},
		});
		expect(r.status).toBe(0);
		expect(r.stdout).toContain(
			"Window: from 2026-09-01T00:00:00.000Z to 2026-12-08T01:00:00.000Z, half-open\n",
		);
	});
});

describe("refusals", () => {
	it("exits 2 naming the accepted forms on a --since that is not one", () => {
		const r = run(["--since", "nope"]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(
			"--since takes an RFC 3339 time with its offset (2026-11-10T16:13:04Z), a date read as 00:00 UTC (2026-11-10), or <N>d for N days before now (30d): nope\n\nUsage: node scripts/measure-bundle-cost.js",
		);
	});

	it("exits 2 with the usage on an unknown flag", () => {
		const r = run(["--until", "2026-09-01"]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("unknown flag: --until");
		expect(r.stderr).toContain("Usage: node scripts/measure-bundle-cost.js");
	});
});

describe("runtime failures", () => {
	it("exits 1 on a corpus it cannot read", () => {
		const r = runInProcess(SCRIPT, [], {
			env: { ...process.env, WFC_TRANSCRIPT_DIR: path.join(corpus, "gone") },
		});
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("Cannot read the transcript corpus");
	});

	it("exits 1 when no issue-closing session falls in the window", () => {
		const r = run(["--since", "2026-09-01"]);
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("No issue-closing session");
	});
});
