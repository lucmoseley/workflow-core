// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { gateLines } from "./lib/duet-dispatch.mts";
import { writeFakeBin } from "./lib/fake-bin.ts";
import { buildPrintedAnswer, readGhLog, stubGhRoutes } from "./lib/gh-stub.ts";
import { defineTemplate } from "./lib/git-fixture.ts";
import { readGuardErrorsLog } from "./lib/guard-errors-log-testkit.ts";
import { keptSpawn } from "./lib/kept-spawn.js";
import { shellQuote } from "./lib/sh-quote.mts";

const SCRIPT = path.join(__dirname, "report-duet-dispatch-due.mts");
const TITLE = "Duet dispatch due";
const NOW_10AM_PST = "2026-12-15T18:00:00Z";
const HOUR = 3_600_000;

interface Comment {
	body: string;
	created_at: string;
}

const buildRunRecord = (day: string, sent = "#7"): Comment => ({
	body: `**Duet run:** mantahostels ${day} — sent ${sent}\nCredit before $75, after $40.`,
	created_at: `${day}T18:00:00Z`,
});

const TICKET = { number: 9, title: "Fix a", body: "Paths: scripts/a.js\n" };

const OPEN_DUE = {
	number: 5,
	title: TITLE,
	labels: [],
	closedAt: null,
	createdAt: "2026-12-14T18:00:00Z",
};

const hostRepo = defineTemplate({
	core: (dir) => {
		execFileSync("git", ["init", "-q", dir]);
		fs.mkdirSync(path.join(dir, ".claude-plugin"));
		fs.writeFileSync(
			path.join(dir, ".claude-plugin", "plugin.json"),
			JSON.stringify({ name: "workflow-core" }),
		);
		fs.mkdirSync(path.join(dir, ".claude"));
		fs.writeFileSync(
			path.join(dir, ".claude", "guard-registry-anchors.json"),
			"{}",
		);
		fs.mkdirSync(path.join(dir, "scripts"));
		fs.writeFileSync(path.join(dir, "scripts", "a.js"), "");
		execFileSync("git", ["add", "."], { cwd: dir });
	},
	adopter: (dir) => {
		execFileSync("git", ["init", "-q", dir]);
	},
});

let base: string;
let root: string;
let argvLog: string;

beforeEach(() => {
	base = fs.mkdtempSync(path.join(os.tmpdir(), "duet-dispatch-due-"));
	argvLog = path.join(base, "gh-argv.log");
	fs.writeFileSync(path.join(base, "issue-body.js"), "");
});
afterEach(() => {
	fs.rmSync(base, { recursive: true, force: true });
});

const buildTracker = (
	comments: Comment[] = [],
	open: unknown[] = [],
	failing = false,
	tickets: unknown[] = [TICKET],
) =>
	stubGhRoutes(
		base,
		{
			"repos/{owner}/{repo}/issues/7869/comments?per_page=100":
				buildPrintedAnswer(JSON.stringify([comments])),
			"repos/{owner}/{repo}/issues?per_page=100&state=open": buildPrintedAnswer(
				JSON.stringify([tickets]),
			),
			"issue list --state open*": buildPrintedAnswer(JSON.stringify(open)),
			"issue view*": buildPrintedAnswer("an older body"),
			"issue create*": buildPrintedAnswer("https://github.com/o/r/issues/999"),
			"issue close*": buildPrintedAnswer(""),
		},
		{ log: argvLog, failing },
	).gh;

const config = () => path.join(base, "config");

const buildPickNext = () =>
	writeFakeBin(
		path.join(base, "bin"),
		"node",
		`for a; do last=$a; done\nprintf '%s' ${shellQuote(TICKET.body)} > "$last/${TICKET.number}.md"\nprintf '%s' ${shellQuote(
			JSON.stringify({
				frontier: [{ ...TICKET, takes: ["implement"] }],
				bodiesDumped: { dir: "d", count: 1, error: null },
			}),
		)}`,
	);

function run(gh = buildTracker(), at = NOW_10AM_PST) {
	const out = keptSpawn("boundary").spawnSync(process.execPath, [SCRIPT], {
		cwd: root,
		encoding: "utf8",
		env: {
			...process.env,
			WFC_GH: gh,
			WFC_NODE: buildPickNext(),
			WFC_ISSUE_BODY: path.join(base, "issue-body.js"),
			CLAUDE_PROJECT_DIR: root,
			CLAUDE_CONFIG_DIR: config(),
			WFC_CLAUDE_CONFIG_A: config(),
			WFC_CLAUDE_CONFIG_B: config(),
			WFC_CLAUDE_CONFIG_C: config(),
			WFC_NOW: at,
		},
	});
	return { code: out.status, stdout: out.stdout, stderr: out.stderr };
}

const readGhCalls = () => readGhLog(argvLog);
const readCallsOf = (verb: string) =>
	readGhCalls()
		.split(/\n(?=issue |api )/)
		.filter((l) => l.startsWith(`issue ${verb}`));

describe("in workflow-core", () => {
	beforeEach(() => {
		root = hostRepo.instantiate(path.join(base, "repo"), "core");
	});

	it("files one Duet dispatch due issue on an eligible ticket with no run sent that day", () => {
		const { code, stdout } = run(buildTracker([buildRunRecord("2026-12-14")]));
		expect(code).toBe(0);
		expect(stdout).toContain(
			"a thread may take these tickets: #9. Filed https://github.com/o/r/issues/999",
		);
		const creates = readCallsOf("create");
		expect(creates).toHaveLength(1);
		expect(creates[0]).toContain(`--title ${TITLE}`);
		expect(creates[0]).toContain("--label takes:implement");
		expect(creates[0]).toContain("`docs/agents/duet-dispatch.md`");
		expect(creates[0]).toContain("once step 7 records the run");
	});

	it("refreshes the open one, filing no second", () => {
		const { code, stdout, stderr } = run(buildTracker([], [OPEN_DUE]));
		expect(code).toBe(0);
		expect(stderr).toBe("");
		expect(stdout).toContain("a thread may take these tickets: #9.");
		expect(readCallsOf("create")).toEqual([]);
	});

	it("closes the open one once a run is recorded on #7869 for today", () => {
		const { code, stdout } = run(
			buildTracker([buildRunRecord("2026-12-15")], [OPEN_DUE]),
		);
		expect(code).toBe(0);
		expect(stdout).toContain(
			"#7869 records a Duet run that sent tickets on 2026-12-15: closed #5.",
		);
		expect(readCallsOf("close")[0]).toMatch(/^issue close 5 --comment /);
		expect(readCallsOf("create")).toEqual([]);
	});

	it("files nothing with no eligible ticket and no thread", () => {
		const { code, stdout } = run(buildTracker([], [], false, []));
		expect(code).toBe(0);
		expect(stdout).toContain("no thread to settle: nothing filed.");
		expect(readCallsOf("create")).toEqual([]);
	});

	it("files when a ticket turns up after an empty run the same day", () => {
		const empty = buildRunRecord("2026-12-15", "none");
		run(buildTracker([empty]));
		expect(readCallsOf("create")).toHaveLength(1);
	});

	it("files on a landed thread whose gate still stands", () => {
		const remote = path.join(base, "remote.git");
		execFileSync("git", ["init", "-q", "--bare", remote]);
		execFileSync("git", ["remote", "add", "origin", remote], { cwd: root });
		const markers = path.join(root, ".claude", "tmp", "markers");
		fs.mkdirSync(markers, { recursive: true });
		fs.writeFileSync(
			path.join(markers, ".queue-log.jsonl"),
			`${JSON.stringify({ at: NOW_10AM_PST, event: "land", ref: "refs/heads/queue/duet-7", sha: "a".repeat(40) })}\n`,
		);
		const gated = { number: 7, title: "Fix b", body: gateLines(7, "x.mts") };
		const { stdout, stderr } = run(buildTracker([], [], false, [gated]));
		expect(stderr).toBe("");
		expect(stdout).toContain("threads wait to be settled: #7. Filed");
	});

	it("reads at most once an hour", () => {
		const gh = buildTracker();
		run(gh);
		const calls = readGhCalls();
		const again = run(
			gh,
			new Date(Date.parse(NOW_10AM_PST) + HOUR - 60_000).toISOString(),
		);
		expect(again.code).toBe(0);
		expect(again.stdout).toContain("under an hour ago; nothing read");
		expect(readGhCalls()).toBe(calls);
	});

	it("fails open on a gh failure: one line in the error log, exit 0", () => {
		const { code, stderr } = run(buildTracker([], [], true));
		expect(code).toBe(0);
		expect(stderr).toContain("FAILED OPEN: ");
		expect(stderr).toContain("the next reading, an hour or more on, retries");
		expect(readGuardErrorsLog(config())).toContain("report-duet-dispatch-due");
		expect(readCallsOf("create")).toEqual([]);
	});
});

describe("in an adopter repo", () => {
	it("files nothing and calls no gh", () => {
		root = hostRepo.instantiate(path.join(base, "repo"), "adopter");
		const { code, stdout } = run();
		expect(code).toBe(0);
		expect(stdout).toContain("Not workflow-core itself");
		expect(readGhCalls()).toBe("");
	});
});
