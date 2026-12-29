// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installGhStubServer } from "./lib/gh-stub.ts";
import { defineTemplate, identityRepoTemplate } from "./lib/git-fixture.ts";
import { keptSpawn } from "./lib/kept-spawn.js";
import { gitTrimmedIn } from "./lib/repo-tree-testkit.ts";

const SCRIPT = path.join(__dirname, "measure-repo-gain.mts");
const NOW = "2026-12-28T09:00:00Z";
const serveGh =
	installGhStubServer(`const search = argv[argv.indexOf("--search") + 1] || "";
const issue = { number: 1, title: "t", body: "**Felt in:** elsewhere", labels: [], closedAt: "2026-12-10T01:00:00Z" };
out(JSON.stringify(search.startsWith("closed:") ? [issue] : []) + "\\n");
`);

const hostRepo = defineTemplate((dir) => {
	identityRepoTemplate(dir);
	fs.writeFileSync(
		path.join(dir, "CLAUDE.md"),
		"# CLAUDE.md\n\n## Project\n\nIt serves.\n",
	);
	gitTrimmedIn(dir, "add", "CLAUDE.md");
	gitTrimmedIn(dir, "commit", "-q", "-m", "c");
	gitTrimmedIn(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
});

let root: string;
beforeEach(() => {
	root = fs.mkdtempSync(path.join(os.tmpdir(), "repo-gain-run-"));
	hostRepo.instantiate(root);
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

const run = (args: string[]) =>
	keptSpawn("boundary").spawnSync(
		process.execPath,
		[SCRIPT, "--root", root, "--now", NOW, ...args],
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

const drawTo = (file: string) => {
	const r = run(["--draw", "--if-due"]);
	fs.writeFileSync(path.join(root, file), r.stdout);
	return r;
};
const read = (claims: string, marks: unknown, now = NOW) => {
	fs.writeFileSync(path.join(root, "marks.json"), JSON.stringify(marks));
	return run([
		...["--now", now, "--write", "--claims", path.join(root, claims)],
		...["--sample", path.join(root, "sample.json")],
		...["--marks", path.join(root, "marks.json")],
	]);
};
const MARKS = { "workflow-core": { 1: "step" } };

describe("a four-weekly gain reading (#8637, #8645)", () => {
	it("draws a sample, writes its rows and prints the table, then is not due", () => {
		const drawn = drawTo("sample.json");
		expect(drawn.stderr).toBe("");
		expect(JSON.parse(drawn.stdout).repos).toEqual([
			{
				repo: "workflow-core",
				purpose: "It serves.",
				tickets: [{ number: 1, title: "t", opening: "**Felt in:** elsewhere" }],
			},
		]);
		const r = read("claims.jsonl", MARKS);
		expect(r.stderr).toContain("felt in elsewhere: no repo here has that name");
		expect(r.status).toBe(0);
		expect(r.stdout).toContain("| workflow-core | 2026-12-28 | 1 | 12 (12–12)");
		expect(r.stdout).toContain("| 100% (21%–100%), 1 of 1 |");
		expect(r.stdout).toContain("Balance slipped: none.");
		const kinds = fs
			.readFileSync(dataset(), "utf8")
			.trim()
			.split("\n")
			.map((l) => JSON.parse(l).kind);
		expect(kinds).toEqual(["repo", "seats", "balance"]);
		expect(drawTo("again.json").stdout).toContain(
			"Not due: the newest reading is 0 days old, under 28.",
		);
		const again = read("claims.jsonl", MARKS);
		expect(again.stderr).toContain("already holds the reading of 2026-12-28");
		expect(again.status).toBe(3);
	});

	it("writes nothing where the claim rows, a mark or the sample's window do not fit", () => {
		drawTo("sample.json");
		const unread = [
			[read("absent.jsonl", MARKS), "absent.jsonl: no such file"],
			[read("claims.jsonl", { "workflow-core": {} }), "workflow-core#1 is not"],
			[
				read("claims.jsonl", MARKS, "2026-12-30T09:00:00Z"),
				"pass --now 2026-12-28T00:00:00.000Z",
			],
		] as const;
		for (const [r, message] of unread) {
			expect(r.stderr).toContain(message);
			expect(r.status).toBe(3);
		}
		expect(fs.existsSync(dataset())).toBe(false);
	});

	it("leaves a repo with no purpose line out of the sample, and still reads the rest of its row", () => {
		fs.writeFileSync(path.join(root, "CLAUDE.md"), "# CLAUDE.md\n");
		gitTrimmedIn(root, "commit", "-q", "-m", "d", "--", "CLAUDE.md");
		gitTrimmedIn(root, "update-ref", "refs/remotes/origin/main", "HEAD");
		const drawn = drawTo("sample.json");
		expect(drawn.stderr).toContain("workflow-core: not drawn: CLAUDE.md");
		expect(JSON.parse(drawn.stdout).repos).toEqual([]);
		expect(read("claims.jsonl", {}).stdout).toMatch(/12 \(12–12\).*\| n\/a \|/);
	});

	it("refuses a reading with no marks", () => {
		const r = run(["--write"]);
		expect(r.stderr).toContain("a reading needs --sample and --marks");
		expect(r.status).toBe(2);
	});
});
