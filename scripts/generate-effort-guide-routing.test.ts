// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runInProcess } from "./lib/run-in-process.js";

const SCRIPT = path.join(__dirname, "generate-effort-guide-routing.js");
const FIXTURE = path.join(__dirname, "fixtures/model-routing/fixture.json");
const GUIDE = path.join(__dirname, "../docs/effort-guide.md");
const REAL = path.join(__dirname, "lib/model-routing.json");
const PROSE = "# Guide\n\nBefore.\n\n";
const AFTER = "\n\nAfter.\n";

let dir: string;
let guide: string;
let config: string;
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "effort-routing-"));
	guide = path.join(dir, "guide.md");
	config = path.join(dir, "config");
	fs.mkdirSync(config);
	fs.writeFileSync(
		guide,
		`${PROSE}<!-- routing:begin -->\nstale\n<!-- routing:end -->${AFTER}`,
	);
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const run = (args: string[], routing = FIXTURE) =>
	runInProcess(SCRIPT, [...args, "--guide", guide, "--no-claim"], {
		env: {
			...process.env,
			WFC_MODEL_ROUTING: routing,
			CLAUDE_CONFIG_DIR: config,
		},
	});

describe("generate-effort-guide-routing", () => {
	it("fails --check on a stale block, and a write renders the fixture's rows between the markers alone", () => {
		expect(run(["--check"]).status).toBe(1);
		expect(fs.readFileSync(guide, "utf8")).toContain("stale");
		expect(run([]).status).toBe(0);
		const text = fs.readFileSync(guide, "utf8");
		expect(text.startsWith(PROSE)).toBe(true);
		expect(text.endsWith(`<!-- routing:end -->${AFTER}`)).toBe(true);
		expect(text.split("\n").filter((l) => l.startsWith("|"))).toEqual([
			"| Job | Burn off | Burn on |",
			"|---|---|---|",
			"| Every session | `test-haiku-1`, `low` | `test-haiku-1`, `low` |",
			"| Code review | `test-opus-2`, `high` | `test-sonnet-1`, `high` |",
			"| A subagent naming no model | its parent's | `test-fable-1`, `high` |",
			"| The `concision-reader` agent type | `test-haiku-1`, `high` | `test-sonnet-1`, `low` |",
			"| Every `haiku` dispatch | `test-haiku-1`, `low` | `test-fable-1`, `high` |",
			"| The hook gate judge and every other direct call, every `sonnet` dispatch | `test-opus-2`, as asked, else `high` | `test-sonnet-1`, `max` |",
			"| Legal and regulatory research, every `opus` dispatch | `test-opus-2`, `high` | `test-sonnet-1`, as asked |",
			"| Every `fable` dispatch | `test-fable-1`, `max` | `test-haiku-1`, as asked, else `low` |",
		]);
	});

	it("renders the shipped routing as one row a job, jobs that run alike sharing it (#8430)", () => {
		run([], REAL);
		const rows = fs
			.readFileSync(guide, "utf8")
			.split("\n")
			.filter((l) => l.startsWith("| ") && !l.startsWith("| Job"));
		expect(rows).toHaveLength(5);
		expect(rows[3]).toMatch(
			/concision-reader.*every `haiku` dispatch.*every `sonnet` dispatch/,
		);
	});

	it("passes --check on a fresh render, and fails it once the block is edited", () => {
		run([]);
		expect(run(["--check"]).status).toBe(0);
		const text = fs.readFileSync(guide, "utf8");
		fs.writeFileSync(guide, text.replace("`high` |", "`max` |"));
		const r = run(["--check"]);
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("does not match");
		expect(r.stderr).toContain(guide);
		expect(r.stderr).toContain("Regenerate it");
	});

	it("exits 2 on a guide with no marker pair, writing nothing", () => {
		fs.writeFileSync(guide, PROSE);
		const r = run([]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("no routing:begin / routing:end marker pair");
		expect(fs.readFileSync(guide, "utf8")).toBe(PROSE);
	});

	it("exits 2 where the routing file will not load", () => {
		const broken = path.join(dir, "routing.json");
		fs.writeFileSync(broken, "{");
		const r = run(["--check"], broken);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(broken);
	});

	it("finds the real guide's block matching the real routing file", () => {
		const r = runInProcess(SCRIPT, ["--check", "--guide", GUIDE], {
			env: {
				...process.env,
				WFC_MODEL_ROUTING: REAL,
				CLAUDE_CONFIG_DIR: config,
			},
		});
		expect(r.stderr).toBe("");
		expect(r.status).toBe(0);
	});
});
