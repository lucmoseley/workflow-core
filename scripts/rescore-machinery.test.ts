// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { keptSpawn } from "./lib/kept-spawn.js";

const SCRIPT = path.join(__dirname, "rescore-machinery.mts");
const NOW = "2027-03-20T00:00:00Z";

const UNIT = {
	name: "a unit",
	source: "#1",
	scoring: "catches",
	seconds: 30,
	catchesPer100: 0.12,
	severity: "low",
	rulings: [],
	verdict: "keep",
	pending: null,
	review: null,
};

let root: string;
const data = (f: string) => path.join(root, "docs/data", f);

beforeEach(() => {
	root = fs.mkdtempSync(path.join(os.tmpdir(), "rescore-machinery-"));
	fs.mkdirSync(path.join(root, "docs/data"), { recursive: true });
	fs.writeFileSync(
		data("machinery-units.json"),
		JSON.stringify([
			{ ...UNIT, id: "slow" },
			{ ...UNIT, id: "quick", seconds: 2 },
		]),
	);
	fs.writeFileSync(
		data("machinery-rescore.jsonl"),
		`${JSON.stringify({ mode: "seed", date: "2026-12-15", baseline: 1.3, budget: 3 })}\n`,
	);
	fs.writeFileSync(data("cuts.json"), "[]\n");
	fs.writeFileSync(
		data("lapse-check.jsonl"),
		`${JSON.stringify({ date: "2027-01-05", window: { start: "2026-12-29", end: "2027-01-05" }, closed: 1000, candidates: 10, escapes: 10, founderReaching: 0, per100: 1, baseline: 1.3, budget: 3, escapeList: Array.from({ length: 10 }, (_, i) => ({ issue: i + 1, cuts: [] })), readings: [] })}\n`,
	);
});
afterEach(() => {
	fs.rmSync(root, { recursive: true, force: true });
});

const measured = (v: object) => {
	const file = path.join(root, "measured.json");
	fs.writeFileSync(file, JSON.stringify(v));
	return file;
};

const run = (args: string[]) =>
	keptSpawn("boundary").spawnSync(
		process.execPath,
		[SCRIPT, "--root", root, "--now", NOW, ...args],
		{ encoding: "utf8", env: { ...process.env, CLAUDE_PROJECT_DIR: root } },
	);

const record = () =>
	fs
		.readFileSync(data("machinery-rescore.jsonl"), "utf8")
		.trim()
		.split("\n")
		.map((l) => JSON.parse(l));

describe("a quarterly re-score run", () => {
	it("refuses to write while a unit is not re-measured", () => {
		const r = run([
			"--measured",
			measured({ slow: { seconds: 30, catches: 0, tickets: 2500 } }),
			"--write",
			"--issue",
			"7",
		]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(
			"quick not re-measured; give each figures or a judged verdict in --measured",
		);
		expect(record()).toHaveLength(1);
	});

	it("writes a quarter row with every verdict and the re-set limits", () => {
		const r = run([
			"--measured",
			measured({
				slow: { seconds: 30, catches: 0, tickets: 2500 },
				quick: { verdict: "keep", why: "2 s a ticket" },
			}),
			"--write",
			"--issue",
			"7",
		]);
		expect(r.status).toBe(0);
		expect(r.stdout).toContain("- slow: cut — a delegated decision");
		expect(r.stdout).toContain("Baseline 1 per 100, budget 2 per 100");
		expect(record().at(-1)).toMatchObject({
			mode: "quarter",
			issue: 7,
			baseline: 1,
			budget: 2,
			verdicts: [
				{ unit: "slow", verdict: "cut", route: "delegated" },
				{ unit: "quick", verdict: "keep", route: "none" },
			],
		});
	});

	it("re-scores one unit on a flag, carrying the limits", () => {
		const r = run(["--unit", "slow"]);
		expect(r.status).toBe(0);
		expect(r.stdout).toContain("(slow, on a lapse-check flag)");
		expect(r.stdout).toContain("baseline and budget carry");
	});

	it("refuses an unknown unit, and exits 3 on an unread registry", () => {
		const unknown = run(["--unit", "nope"]);
		expect(unknown.status).toBe(2);
		expect(unknown.stderr).toContain("--unit nope is no registered unit");
		fs.writeFileSync(data("machinery-units.json"), "{");
		const unread = run([]);
		expect(unread.status).toBe(3);
		expect(unread.stderr).toContain("rescore-machinery: ");
	});
});

describe("the checkout a row is written to (#8246)", () => {
	it("appends to the linked worktree it runs in, never the main checkout", () => {
		const git = (...args: string[]) =>
			execFileSync("git", args, { cwd: root, stdio: "pipe" });
		git("init", "-q", "-b", "main");
		git("add", "docs");
		git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "seed");
		const tree = path.join(root, "wt");
		git("worktree", "add", "-q", tree);
		const r = keptSpawn("boundary").spawnSync(
			process.execPath,
			[
				SCRIPT,
				"--now",
				NOW,
				"--unit",
				"slow",
				"--measured",
				measured({ slow: { seconds: 30, catches: 0, tickets: 2500 } }),
				"--write",
				"--issue",
				"7",
			],
			{
				cwd: tree,
				encoding: "utf8",
				env: { ...process.env, CLAUDE_PROJECT_DIR: root },
			},
		);
		expect(r.status).toBe(0);
		expect(
			fs
				.readFileSync(
					path.join(tree, "docs/data/machinery-rescore.jsonl"),
					"utf8",
				)
				.trim()
				.split("\n"),
		).toHaveLength(2);
		expect(record()).toHaveLength(1);
	});
});
