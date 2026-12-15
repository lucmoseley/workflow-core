// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildPrintedAnswer, readGhLog, stubGhRoutes } from "./lib/gh-stub.ts";
import { defineTemplate } from "./lib/git-fixture.ts";
import { keptSpawn } from "./lib/kept-spawn.js";

const SCRIPT = path.join(__dirname, "report-machinery-rescore-due.mts");
const TITLE = "Machinery re-score due";
const SEED = JSON.stringify({
	mode: "seed",
	date: "2026-12-15",
	baseline: 1.3,
	budget: 3,
});

const hostRepo = defineTemplate({
	core: (dir) => {
		execFileSync("git", ["init", "-q", dir]);
		fs.mkdirSync(path.join(dir, ".claude-plugin"));
		fs.writeFileSync(
			path.join(dir, ".claude-plugin", "plugin.json"),
			JSON.stringify({ name: "workflow-core" }),
		);
		fs.mkdirSync(path.join(dir, "docs", "data"), { recursive: true });
		fs.writeFileSync(
			path.join(dir, "docs", "data", "machinery-rescore.jsonl"),
			`${SEED}\n`,
		);
	},
	adopter: (dir) => {
		execFileSync("git", ["init", "-q", dir]);
	},
});

let base: string;
let root: string;
let argvLog: string;

beforeEach(() => {
	base = fs.mkdtempSync(path.join(os.tmpdir(), "machinery-rescore-due-"));
	argvLog = path.join(base, "gh-argv.log");
	fs.writeFileSync(path.join(base, "issue-body.js"), "");
});
afterEach(() => {
	fs.rmSync(base, { recursive: true, force: true });
});

const buildTracker = (closed: unknown[] = []) =>
	stubGhRoutes(
		base,
		{
			"issue list --state closed*": buildPrintedAnswer(JSON.stringify(closed)),
			"issue list --state open*": buildPrintedAnswer("[]"),
			"issue view*": buildPrintedAnswer("an older body"),
			"issue create*": buildPrintedAnswer("https://github.com/o/r/issues/999"),
		},
		{ log: argvLog },
	).gh;

function run(at: string, gh = buildTracker()) {
	const config = path.join(base, "config");
	const out = keptSpawn("boundary").spawnSync(process.execPath, [SCRIPT], {
		cwd: root,
		encoding: "utf8",
		env: {
			...process.env,
			WFC_GH: gh,
			WFC_ISSUE_BODY: path.join(base, "issue-body.js"),
			CLAUDE_PROJECT_DIR: root,
			CLAUDE_CONFIG_DIR: config,
			WFC_NOW: at,
		},
	});
	return { code: out.status, stdout: out.stdout };
}

const readCreates = () =>
	readGhLog(argvLog)
		.split(/\n(?=issue |api )/)
		.filter((l) => l.startsWith("issue create"));

describe("in workflow-core", () => {
	beforeEach(() => {
		root = hostRepo.instantiate(path.join(base, "repo"), "core");
	});

	it("files nothing in the quarter after the seed", () => {
		const { code, stdout } = run("2027-03-01T00:00:00Z");
		expect(code).toBe(0);
		expect(stdout).toContain("next due 2027-03-16: nothing filed.");
		expect(readCreates()).toEqual([]);
	});

	it("files the due issue once the quarter has passed", () => {
		const { stdout } = run("2027-03-16T00:00:00Z");
		expect(stdout).toContain("Filed https://github.com/o/r/issues/999");
		const [create] = readCreates();
		expect(create).toContain(`--title ${TITLE}`);
		expect(create).toContain("--label takes:implement");
		expect(create).toContain("`machinery-rescore` skill");
	});

	it("counts the quarter from the last due issue's close", () => {
		const { stdout } = run(
			"2027-05-01T00:00:00Z",
			buildTracker([
				{
					number: 4,
					title: TITLE,
					labels: [],
					closedAt: "2027-03-20T00:00:00Z",
					createdAt: "2027-03-16T00:00:00Z",
				},
			]),
		);
		expect(stdout).toContain("Last re-score: #4, closed 2027-03-20");
		expect(readCreates()).toEqual([]);
	});
});

describe("in an adopter repo", () => {
	it("files nothing and calls no gh", () => {
		root = hostRepo.instantiate(path.join(base, "repo"), "adopter");
		const { stdout } = run("2027-06-01T00:00:00Z");
		expect(stdout).toContain("Not workflow-core itself");
		expect(readGhLog(argvLog)).toBe("");
	});
});
