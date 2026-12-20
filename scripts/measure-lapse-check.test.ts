// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installGhStubServer } from "./lib/gh-stub.ts";
import {
	cutWorktree,
	defineTemplate,
	identityRepoTemplate,
} from "./lib/git-fixture.ts";
import { keptSpawn } from "./lib/kept-spawn.js";
import { gitTrimmedIn } from "./lib/repo-tree-testkit.ts";

const SCRIPT = path.join(__dirname, "measure-lapse-check.mts");
const NOW = "2026-12-15T09:00:00Z";

const HANDLER = `const fs = require("node:fs");
const path = require("node:path");
const issues = JSON.parse(fs.readFileSync(path.join(env.GH_STUB_DIR, "issues.json"), "utf8"));
const search = argv[argv.indexOf("--search") + 1] || "";
const day = /^closed:(\\d{4}-\\d{2}-\\d{2})$/.exec(search);
out(JSON.stringify(day ? issues.filter((i) => i.closedAt.startsWith(day[1])) : []) + "\\n");
`;
const serveGh = installGhStubServer(HANDLER);

let root: string;
const seed = (dir: string) => {
	fs.mkdirSync(path.join(dir, ".claude"));
	fs.mkdirSync(path.join(dir, "docs/data"), { recursive: true });
	fs.writeFileSync(
		path.join(dir, ".claude/workflow-core.json"),
		JSON.stringify({ tracker: "acme/t" }),
	);
	fs.writeFileSync(path.join(dir, "docs/data/cuts.json"), "[]\n");
	fs.writeFileSync(
		path.join(dir, "docs/data/machinery-rescore.jsonl"),
		`${JSON.stringify({ mode: "seed", date: "2026-12-01", baseline: 1.3, budget: 3 })}\n${JSON.stringify({ mode: "quarter", date: "2026-12-05", baseline: 0.5, budget: 2, verdicts: [] })}\n${JSON.stringify({ mode: "unit", date: "2026-12-06", verdicts: [] })}\n`,
	);
};

beforeEach(() => {
	root = fs.mkdtempSync(path.join(os.tmpdir(), "lapse-check-"));
	seed(root);
	fs.writeFileSync(
		path.join(root, "issues.json"),
		JSON.stringify([
			{
				number: 1,
				title: "Red on main: x",
				body: "",
				closedAt: "2026-12-10T01:00:00Z",
			},
			{
				number: 2,
				title: "Ordinary",
				body: "",
				closedAt: "2026-12-11T01:00:00Z",
			},
		]),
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
				GH_STUB_DIR: root,
				CLAUDE_PROJECT_DIR: root,
			},
		},
	);
const writeVerdicts = (v: object) => {
	const file = path.join(root, "verdicts.json");
	fs.writeFileSync(file, JSON.stringify(v));
	return file;
};
const dataset = () =>
	fs.readFileSync(path.join(root, "docs/data/lapse-check.jsonl"), "utf8");

describe("a weekly lapse-check run (#8064)", () => {
	it("lists the candidates the last row did not classify", () => {
		const r = run([]);
		expect(r.status).toBe(0);
		expect(r.stdout).toContain(
			"2 closed tickets, 1 candidates, 1 not classified",
		);
		expect(r.stdout).toContain("- #1 [red-main] — Red on main: x");
	});

	it("refuses --write without --classified", () => {
		const r = run(["--write"]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("--write needs --classified");
	});

	it("refuses a verdict file that leaves a candidate out", () => {
		const r = run(["--classified", writeVerdicts({})]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("#1 is not classified");
	});

	it("appends the row, which the next run carries forward", () => {
		const r = run([
			"--classified",
			writeVerdicts({ "1": { escape: true } }),
			"--write",
		]);
		expect(r.status).toBe(0);
		expect(r.stdout).toContain(
			"Escapes: 1 in 2 closed = 50 per 100 (baseline 0.5, budget 2.5).",
		);
		expect(JSON.parse(dataset()).verdicts).toEqual({
			"1": { escape: true, founderReaching: false, outsideVisible: false },
		});
		expect(run([]).stdout).toContain("0 not classified");
	});

	it("exits 3 and writes no row where cuts.json will not read", () => {
		fs.writeFileSync(path.join(root, "docs/data/cuts.json"), "{");
		const r = run([
			"--classified",
			writeVerdicts({ "1": { escape: true } }),
			"--write",
		]);
		expect(r.status).toBe(3);
		expect(r.stderr).toContain("measure-lapse-check: inputs unread:");
		expect(fs.existsSync(path.join(root, "docs/data/lapse-check.jsonl"))).toBe(
			false,
		);
	});

	it("exits 1 naming a torn line in a cut's shadow log", () => {
		fs.writeFileSync(
			path.join(root, "torn.jsonl"),
			'{"sha":"abc1234"}\n{"sha\n',
		);
		fs.writeFileSync(
			path.join(root, "docs/data/cuts.json"),
			JSON.stringify([
				{
					id: "notify",
					ticket: 8053,
					cutAt: "2026-12-01T00:00:00Z",
					shadowLog: "torn.jsonl",
					predictedPer100: 0.1,
				},
			]),
		);
		const r = run(["--classified", writeVerdicts({ "1": { escape: false } })]);
		expect(r.status).toBe(1);
		expect(r.stderr).toMatch(
			/shadow log unread: notify: .*torn\.jsonl lines 2 are not JSON/,
		);
	});

	const writeCut = (shadowLog: string) =>
		fs.writeFileSync(
			path.join(root, "docs/data/cuts.json"),
			JSON.stringify([
				{
					id: "notify",
					ticket: 8053,
					cutAt: "2026-12-01T00:00:00Z",
					shadowLog,
					predictedPer100: 0.1,
				},
			]),
		);

	it("counts a not-yet-written shadow log as no commits logged (#8144)", () => {
		writeCut("missing.jsonl");
		const r = run(["--classified", writeVerdicts({ "1": { escape: false } })]);
		expect(r.status).toBe(0);
		expect(r.stderr).toMatch(
			/shadow log absent: notify: no commit logged yet at .*missing\.jsonl/,
		);
	});

	it("names a shadow log whose state directory is not on this machine (#8144)", () => {
		writeCut("elsewhere/state/notify.jsonl");
		const r = run([
			"--classified",
			writeVerdicts({ "1": { escape: true } }),
			"--json",
		]);
		expect(r.status).toBe(0);
		expect(r.stderr).toMatch(
			/shadow log absent: notify: state directory .*elsewhere\/state is not on this machine/,
		);
		expect(JSON.parse(r.stdout).readings).toContainEqual(
			expect.objectContaining({ kind: "untraced", cut: "notify" }),
		);
	});

	it("exits 1 where a present shadow log will not read (#8144)", () => {
		fs.mkdirSync(path.join(root, "dir.jsonl"));
		writeCut("dir.jsonl");
		const r = run(["--classified", writeVerdicts({ "1": { escape: false } })]);
		expect(r.status).toBe(1);
		expect(r.stderr).toMatch(/shadow log unread: notify: .*dir\.jsonl: EISDIR/);
	});
});

const seededRepo = defineTemplate((dir) => {
	identityRepoTemplate(dir);
	seed(dir);
	gitTrimmedIn(dir, "add", ".claude", "docs");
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
				"--classified",
				writeVerdicts({ "1": { escape: true } }),
				"--write",
			],
			{
				cwd: tree,
				encoding: "utf8",
				env: {
					...process.env,
					...serveGh(root).env,
					GH_STUB_DIR: root,
					CLAUDE_PROJECT_DIR: host,
				},
			},
		);
		expect(r.status).toBe(0);
		expect(fs.existsSync(path.join(tree, "docs/data/lapse-check.jsonl"))).toBe(
			true,
		);
		expect(fs.existsSync(path.join(host, "docs/data/lapse-check.jsonl"))).toBe(
			false,
		);
	});
});
