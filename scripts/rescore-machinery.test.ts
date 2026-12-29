// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	cutWorktree,
	defineTemplate,
	identityRepoTemplate,
} from "./lib/git-fixture.ts";
import { keptSpawn } from "./lib/kept-spawn.js";
import { gitTrimmedIn } from "./lib/repo-tree-testkit.ts";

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

const seed = (dir: string) => {
	const at = (f: string) => path.join(dir, "docs/data", f);
	fs.mkdirSync(at(""), { recursive: true });
	fs.writeFileSync(
		at("machinery-units.json"),
		JSON.stringify([
			{ ...UNIT, id: "slow" },
			{ ...UNIT, id: "quick", seconds: 2 },
		]),
	);
	fs.writeFileSync(
		at("machinery-rescore.jsonl"),
		`${JSON.stringify({ mode: "seed", date: "2026-12-15", budget: 3 })}\n`,
	);
	fs.writeFileSync(at("cuts.json"), "[]\n");
	fs.writeFileSync(
		at("lapse-check.jsonl"),
		`${JSON.stringify({ repo: "workflow-core", standing: "own", date: "2027-01-05", window: { start: "2026-12-29", end: "2027-01-05" }, closed: 1000, candidates: 10, escapes: 10, founderReaching: 0, per100: 1, budget: 3, cutFaults: { per100: 0.5, low: 0, high: 2, byCut: [] }, strata: [], escapeList: [], readings: [] })}\n`,
	);
};

beforeEach(() => {
	root = fs.mkdtempSync(path.join(os.tmpdir(), "rescore-machinery-"));
	seed(root);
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

const record = (dir = root) =>
	fs
		.readFileSync(path.join(dir, "docs/data/machinery-rescore.jsonl"), "utf8")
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
		expect(r.stdout).toContain("Loss budget 2 per 100");
		expect(record().at(-1)).toMatchObject({
			mode: "quarter",
			issue: 7,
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
		expect(r.stdout).toContain("the budget carries");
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

	it.each(["machinery-rescore.jsonl", "lapse-check.jsonl"])(
		"exits 3 on a malformed line in %s (#8684)",
		(file) => {
			fs.appendFileSync(data(file), '{"mode":"quarter","budget":2},\n');
			const r = run([]);
			expect(r.status).toBe(3);
			expect(r.stderr).toContain(`${file}: lines 2 are not JSON`);
		},
	);
});

const seededRepo = defineTemplate((dir) => {
	identityRepoTemplate(dir);
	seed(dir);
	gitTrimmedIn(dir, "add", "docs");
	gitTrimmedIn(dir, "commit", "-qm", "seed");
});

describe("the checkout a row is written to (#8246)", () => {
	it("appends to the linked worktree it runs in, never the main checkout", () => {
		const host = seededRepo.instantiate(path.join(root, "host"));
		const tree = cutWorktree(host);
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
				env: { ...process.env, CLAUDE_PROJECT_DIR: host },
			},
		);
		expect(r.status).toBe(0);
		expect(record(tree)).toHaveLength(2);
		expect(record(host)).toHaveLength(1);
	});
});
