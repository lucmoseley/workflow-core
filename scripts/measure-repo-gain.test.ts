// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installGhStubServer } from "./lib/gh-stub.ts";
import { keptSpawn } from "./lib/kept-spawn.js";
import { gitTrimmedIn } from "./lib/repo-tree-testkit.ts";

const SCRIPT = path.join(__dirname, "measure-repo-gain.mts");
const NOW = "2026-12-28T09:00:00Z";
const serveGh =
	installGhStubServer(`const search = argv[argv.indexOf("--search") + 1] || "";
const issue = { number: 1, title: "t", body: "**Felt in:** elsewhere", labels: [], closedAt: "2026-12-10T01:00:00Z" };
out(JSON.stringify(search.startsWith("closed:") ? [issue] : []) + "\\n");
`);

let root: string;
beforeEach(() => {
	root = fs.mkdtempSync(path.join(os.tmpdir(), "repo-gain-run-"));
	gitTrimmedIn(root, "init", "-q");
	fs.mkdirSync(path.join(root, "home/.claude"), { recursive: true });
	fs.mkdirSync(path.join(root, ".claude"));
	fs.mkdirSync(path.join(root, "docs/data"), { recursive: true });
	fs.writeFileSync(
		path.join(root, ".claude/workflow-core.json"),
		JSON.stringify({ tracker: "acme/t" }),
	);
	fs.writeFileSync(path.join(root, "docs/data/repo-states.json"), "[]\n");
	fs.writeFileSync(
		path.join(root, "claims.jsonl"),
		`${JSON.stringify({ tracker: "acme/t", issue: 1, labels: [], processing_min: 12 })}\n`,
	);
});
afterEach(() => {
	fs.rmSync(root, { recursive: true, force: true });
});

const run = (args: string[], claims = "claims.jsonl") =>
	keptSpawn("boundary").spawnSync(
		process.execPath,
		[
			SCRIPT,
			"--root",
			root,
			"--now",
			NOW,
			"--claims",
			path.join(root, claims),
			...args,
		],
		{
			cwd: root,
			encoding: "utf8",
			env: {
				...process.env,
				...serveGh(root).env,
				CLAUDE_PROJECT_DIR: root,
				HOME: path.join(root, "home"),
			},
		},
	);
const dataset = () => path.join(root, "docs/data/repo-gain.jsonl");

describe("a four-weekly gain reading (#8637)", () => {
	it("writes its rows and prints the table, then is not due", () => {
		const r = run(["--write", "--if-due"]);
		expect(r.stderr).toContain("felt in elsewhere: no repo here has that name");
		expect(r.status).toBe(0);
		expect(r.stdout).toContain("| workflow-core | 2026-12-28 | 1 | 12 (12–12)");
		expect(r.stdout).toContain("Balance slipped: none.");
		const kinds = fs
			.readFileSync(dataset(), "utf8")
			.trim()
			.split("\n")
			.map((l) => JSON.parse(l).kind);
		expect(kinds).toEqual(["repo", "seats", "balance"]);
		expect(run(["--if-due"]).stdout).toContain(
			"Not due: the newest reading is 0 days old, under 28.",
		);
	});

	it("writes nothing where the claim rows are unread", () => {
		const r = run(["--write"], "absent.jsonl");
		expect(r.status).toBe(3);
		expect(r.stderr).toContain("absent.jsonl: no such file");
		expect(fs.existsSync(dataset())).toBe(false);
	});
});
