// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildPrintedAnswer, stubGhRoutes } from "./lib/gh-stub.ts";
import { defineTemplate } from "./lib/git-fixture.ts";
import { readGuardErrorsLog } from "./lib/guard-errors-log-testkit.ts";
import { keptSpawn } from "./lib/kept-spawn.js";

const SCRIPT = path.join(__dirname, "report-duet-dispatch-due.mts");
const TITLE = "Duet dispatch due";
const NOW_10AM_PST = "2026-12-15T18:00:00Z";
const HOUR = 3_600_000;

interface Comment {
	body: string;
	created_at: string;
}

const buildRunRecord = (createdAt: string): Comment => ({
	body: "**Duet run:** mantahostels\nCredit before $75, after $40.",
	created_at: createdAt,
});

const openDue = {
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

const tracker = (
	comments: Comment[] = [],
	open: unknown[] = [],
	failing = false,
) =>
	stubGhRoutes(
		base,
		{
			"repos/{owner}/{repo}/issues/7869/comments?per_page=100":
				buildPrintedAnswer(JSON.stringify([comments])),
			"issue list --state open*": buildPrintedAnswer(JSON.stringify(open)),
			"issue view*": buildPrintedAnswer("an older body"),
			"issue create*": buildPrintedAnswer("https://github.com/o/r/issues/999"),
			"issue close*": buildPrintedAnswer(""),
		},
		{ log: argvLog, failing },
	).gh;

const config = () => path.join(base, "config");

function run(gh = tracker(), at = NOW_10AM_PST) {
	const out = keptSpawn("boundary").spawnSync(process.execPath, [SCRIPT], {
		cwd: root,
		encoding: "utf8",
		env: {
			...process.env,
			WFC_GH: gh,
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

const ghCalls = () =>
	fs.existsSync(argvLog) ? fs.readFileSync(argvLog, "utf8") : "";
const callsOf = (verb: string) =>
	ghCalls()
		.split(/\n(?=issue |api )/)
		.filter((l) => l.startsWith(`issue ${verb}`));

describe("in workflow-core", () => {
	beforeEach(() => {
		root = hostRepo.instantiate(path.join(base, "repo"), "core");
	});

	it("files one Duet dispatch due issue on a day with no run recorded on #7869", () => {
		const { code, stdout } = run(
			tracker([buildRunRecord("2026-12-14T20:00:00Z")]),
		);
		expect(code).toBe(0);
		expect(stdout).toContain(
			"No Duet run on #7869 for 2026-12-15. Filed https://github.com/o/r/issues/999",
		);
		const creates = callsOf("create");
		expect(creates).toHaveLength(1);
		expect(creates[0]).toContain(`--title ${TITLE}`);
		expect(creates[0]).toContain("--label takes:implement");
		expect(creates[0]).toContain("`docs/agents/duet-dispatch.md`");
		expect(creates[0]).toContain("once step 7 records the run");
	});

	it("refreshes the open one, filing no second", () => {
		const { code, stdout, stderr } = run(tracker([], [openDue]));
		expect(code).toBe(0);
		expect(stderr).toBe("");
		expect(stdout).toContain("No Duet run on #7869 for 2026-12-15.");
		expect(callsOf("create")).toEqual([]);
	});

	it("files nothing once a run is recorded on #7869 for today, Pacific, across two UTC days", () => {
		const recordedAt1amPst = "2026-12-15T09:00:00Z";
		const readAt8pmPst = "2026-12-16T04:00:00Z";
		const { code, stdout } = run(
			tracker([buildRunRecord(recordedAt1amPst)]),
			readAt8pmPst,
		);
		expect(code).toBe(0);
		expect(stdout).toContain(
			"A Duet run is recorded on #7869 for 2026-12-15: nothing filed.",
		);
		expect(callsOf("create")).toEqual([]);
	});

	it("closes the open one once a run is recorded on #7869 for today", () => {
		const { code, stdout } = run(
			tracker([buildRunRecord("2026-12-15T17:00:00Z")], [openDue]),
		);
		expect(code).toBe(0);
		expect(stdout).toContain(
			"A Duet run is recorded on #7869 for 2026-12-15: closed #5.",
		);
		expect(callsOf("close")[0]).toMatch(/^issue close 5 --comment /);
		expect(callsOf("create")).toEqual([]);
	});

	it.each([
		["a comment without the run line", "a note on the map"],
		["a run line in a code block", "    **Duet run:** mantahostels"],
	])("takes %s for no run", (_what, body) => {
		const { code, stdout } = run(tracker([{ body, created_at: NOW_10AM_PST }]));
		expect(code).toBe(0);
		expect(stdout).toContain("No Duet run on #7869 for 2026-12-15.");
		expect(callsOf("create")).toHaveLength(1);
	});

	it("reads at most once an hour", () => {
		const gh = tracker();
		run(gh);
		const calls = ghCalls();
		const again = run(
			gh,
			new Date(Date.parse(NOW_10AM_PST) + HOUR - 60_000).toISOString(),
		);
		expect(again.code).toBe(0);
		expect(again.stdout).toContain("under an hour ago; nothing read");
		expect(ghCalls()).toBe(calls);
	});

	it("files on 8 Jan 2027 at 23:00 PST", () => {
		const { code, stdout } = run(tracker(), "2027-01-09T07:00:00Z");
		expect(code).toBe(0);
		expect(stdout).toContain("No Duet run on #7869 for 2027-01-08.");
		expect(callsOf("create")).toHaveLength(1);
	});

	it("files nothing after 8 Jan 2027, Pacific", () => {
		const { code, stdout } = run(tracker(), "2027-01-09T08:00:00Z");
		expect(code).toBe(0);
		expect(stdout).toContain(
			"The Duet credit ended on 8 Jan 2027 11:59 PM PST: nothing filed.",
		);
		expect(callsOf("create")).toEqual([]);
		expect(ghCalls()).not.toContain("7869/comments");
	});

	it("closes the open one after 8 Jan 2027, Pacific", () => {
		const { code, stdout } = run(
			tracker([], [openDue]),
			"2027-01-09T08:00:00Z",
		);
		expect(code).toBe(0);
		expect(stdout).toContain(
			"The Duet credit ended on 8 Jan 2027 11:59 PM PST: closed #5.",
		);
		expect(callsOf("close")[0]).toMatch(/^issue close 5 --comment /);
		expect(callsOf("create")).toEqual([]);
	});

	it("fails open on a gh failure: one line in the error log, exit 0", () => {
		const { code, stderr } = run(tracker([], [], true));
		expect(code).toBe(0);
		expect(stderr).toContain("FAILED OPEN: ");
		expect(stderr).toContain("the next reading, an hour or more on, retries");
		expect(readGuardErrorsLog(config())).toContain("report-duet-dispatch-due");
		expect(callsOf("create")).toEqual([]);
	});
});

describe("in an adopter repo", () => {
	it("files nothing and calls no gh", () => {
		root = hostRepo.instantiate(path.join(base, "repo"), "adopter");
		const { code, stdout } = run();
		expect(code).toBe(0);
		expect(stdout).toContain("Not workflow-core itself");
		expect(ghCalls()).toBe("");
	});
});
