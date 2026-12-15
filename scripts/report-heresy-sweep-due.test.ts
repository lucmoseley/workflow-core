// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildPrintedAnswer, stubGhRoutes } from "./lib/gh-stub.ts";
import { initGitRepo } from "./lib/git-fixture.ts";
import { readGuardErrorsLog } from "./lib/guard-errors-log-testkit.ts";
import { plantLiveLock } from "./lib/pid-lock-testkit.ts";
import { runInProcess } from "./lib/run-in-process.js";

const SCRIPT = path.join(__dirname, "report-heresy-sweep-due.js");
const TITLE = "Heresy sweep due";
const STAMP = ".heresy-sweep-read";
const LOCK = ".heresy-sweep-read.lock";
const NOW = "2026-10-29T06:00:00Z";
const DAY = 24 * 3_600_000;

interface Issue {
	number: number;
	title: string;
	labels: never[];
	closedAt: string | null;
	createdAt: string;
}

const buildClosedSweep = (closedAt: string): Issue => ({
	number: 100,
	title: TITLE,
	labels: [],
	closedAt,
	createdAt: "2026-09-01T00:00:00Z",
});
const buildOpenSweep = (createdAt: string): Issue => ({
	number: 5,
	title: TITLE,
	labels: [],
	closedAt: null,
	createdAt,
});

let base: string;
let root: string;
let config: string;
let argvLog: string;
let bodyLog: string;
let bodyScript: string;

beforeEach(() => {
	base = fs.mkdtempSync(path.join(os.tmpdir(), "heresy-sweep-"));
	root = path.join(base, "repo");
	const hooks = path.join(base, "hooks");
	fs.mkdirSync(hooks);
	initGitRepo(root, hooks);
	config = path.join(base, "config");
	argvLog = path.join(base, "gh-argv.log");
	bodyLog = path.join(base, "issue-body-argv.log");
	bodyScript = path.join(base, "issue-body.js");
	fs.writeFileSync(
		bodyScript,
		`require("node:fs").appendFileSync(${JSON.stringify(bodyLog)}, process.argv.slice(2).join(" ") + "\\n");`,
	);
});
afterEach(() => {
	fs.rmSync(base, { recursive: true, force: true });
});

const tracker = (
	{ closed = [], open = [] }: { closed?: Issue[]; open?: Issue[] } = {},
	failing = false,
) =>
	stubGhRoutes(
		base,
		{
			"issue list --state closed*": buildPrintedAnswer(JSON.stringify(closed)),
			"issue list --state open*": buildPrintedAnswer(JSON.stringify(open)),
			"issue view*": buildPrintedAnswer("an older body"),
			"issue create*": buildPrintedAnswer("https://github.com/o/r/issues/999"),
		},
		{ log: argvLog, failing },
	).gh;

function run(args: string[], gh = tracker(), at = NOW) {
	const out = runInProcess(SCRIPT, args, {
		cwd: root,
		env: {
			...process.env,
			WFC_GH: gh,
			WFC_ISSUE_BODY: bodyScript,
			CLAUDE_PROJECT_DIR: root,
			CLAUDE_CONFIG_DIR: config,
			WFC_CLAUDE_CONFIG_A: config,
			WFC_CLAUDE_CONFIG_B: config,
			WFC_CLAUDE_CONFIG_C: config,
			WFC_NOW: at,
		},
	});
	return { code: out.status, stdout: out.stdout, stderr: out.stderr };
}

const read = (f: string) =>
	fs.existsSync(f) ? fs.readFileSync(f, "utf8") : "";
const ghCalls = () => read(argvLog);
const readCreates = () =>
	ghCalls()
		.split(/\n(?=issue (?:list|view|create|edit) )/)
		.filter((l) => l.startsWith("issue create"));

describe("the daily filing run", () => {
	it("files the due issue where none was ever filed, pointing at the heresy-sweep skill", () => {
		const { code, stdout } = run([]);
		expect(code).toBe(0);
		expect(stdout).toContain(
			"Last sweep: none; no *Heresy sweep due* issue was ever filed. Filed https://github.com/o/r/issues/999",
		);
		const creates = readCreates();
		expect(creates).toHaveLength(1);
		expect(creates[0]).toContain(`--title ${TITLE}`);
		expect(creates[0]).toContain("--label takes:implement");
		expect(creates[0]).toContain("run the `heresy-sweep` skill");
	});

	it("files nothing under 30 days after the last sweep's close", () => {
		const closedAt = new Date(Date.parse(NOW) - 30 * DAY + 60_000);
		const gh = tracker({ closed: [buildClosedSweep(closedAt.toISOString())] });

		const { code, stdout } = run([], gh);
		expect(code).toBe(0);
		expect(stdout).toContain(
			"Last sweep: #100, closed 2026-09-29; under 30 days since 2026-09-29: nothing filed.",
		);
		expect(readCreates()).toEqual([]);
	});

	it("files 30 days after the last sweep's close, with that sweep in the body", () => {
		const closedAt = new Date(Date.parse(NOW) - 30 * DAY);
		const gh = tracker({ closed: [buildClosedSweep(closedAt.toISOString())] });

		const { stdout } = run([], gh);
		expect(stdout).toContain("30 days have passed since 2026-09-29.");
		expect(stdout).toContain("Filed https://github.com/o/r/issues/999");
		expect(readCreates()[0]).toContain("Last sweep: #100, closed 2026-09-29.");
	});

	it("refreshes the open due issue's body and files nothing new", () => {
		const gh = tracker({
			closed: [buildClosedSweep("2026-09-01T00:00:00Z")],
			open: [buildOpenSweep("2026-10-01T00:00:00Z")],
		});

		const { code, stdout } = run([], gh);
		expect(code).toBe(0);
		expect(stdout).toContain("Refreshed #5.");
		expect(readCreates()).toEqual([]);
		expect(read(bodyLog)).toMatch(/^replace 5 --file /);
	});

	it("counts from the open one's creation where none has closed", () => {
		const gh = tracker({ open: [buildOpenSweep("2026-10-10T00:00:00Z")] });

		const { stdout } = run([], gh);
		expect(stdout).toContain(
			"Last sweep: none closed; #5 open since 2026-10-10; under 30 days since 2026-10-10: nothing filed.",
		);
		expect(read(bodyLog)).toBe("");
	});

	it("reads at most once a day", () => {
		const gh = tracker();
		run([], gh);
		expect(fs.existsSync(path.join(root, ".git", STAMP))).toBe(true);
		const calls = ghCalls();

		const again = run(
			[],
			gh,
			new Date(Date.parse(NOW) + DAY - 60_000).toISOString(),
		);
		expect(again.stdout).toContain("under a day ago; nothing read");
		expect(ghCalls()).toBe(calls);
	});

	it("reads nothing while another run holds a live lock", async () => {
		await plantLiveLock(
			path.join(root, ".git", LOCK),
			"report-heresy-sweep-due.js",
		);

		const { code, stdout } = run([]);
		expect(code).toBe(0);
		expect(stdout).toContain("Another run is reading; nothing read.");
		expect(ghCalls()).toBe("");
	});

	it("fails open, recorded, on a directory at the lock's path, reading nothing (#4016)", () => {
		fs.mkdirSync(path.join(root, ".git", LOCK));

		const { code, stderr } = run([]);
		expect(code).toBe(0);
		expect(stderr).toContain("FAILED OPEN: ");
		expect(stderr).toContain("no lock can be taken there");
		expect(ghCalls()).toBe("");
	});

	it("fails open on a gh failure: one line in the error log, exit 0", () => {
		const { code, stderr } = run([], tracker({}, true));
		expect(code).toBe(0);
		expect(stderr).toContain("FAILED OPEN: ");
		expect(stderr).toContain("gh auth login");
		expect(stderr).toContain("the next reading, a day or more on, retries");
		expect(readGuardErrorsLog(config)).toContain("report-heresy-sweep-due");
		expect(readCreates()).toEqual([]);
	});
});

describe("--dry-run", () => {
	it("prints the last sweep, the next due date and why, and writes nothing", () => {
		const gh = tracker({ closed: [buildClosedSweep("2026-10-15T12:00:00Z")] });

		const { code, stdout } = run(["--dry-run"], gh);
		expect(code).toBe(0);
		expect(stdout).toBe(
			[
				"Last sweep: #100, closed 2026-10-15",
				"Next due: 2026-11-14",
				"Why: under 30 days since 2026-10-15",
				"Not due: a filing run would file nothing.",
				"Dry run: nothing filed.",
				"",
			].join("\n"),
		);
		expect(ghCalls()).not.toMatch(/issue (?:create|edit)/);
		expect(read(bodyLog)).toBe("");
		expect(fs.existsSync(path.join(root, ".git", STAMP))).toBe(false);
	});

	it("says a filing run would file where none was ever filed", () => {
		const { stdout } = run(["--dry-run"]);
		expect(stdout).toContain("Next due: now");
		expect(stdout).toContain(
			"Due: a filing run would file or refresh the due issue.",
		);
		expect(readCreates()).toEqual([]);
	});

	it("is BROKEN, exit 2, naming gh's reason, on a gh failure", () => {
		const { code, stderr } = run(["--dry-run"], tracker({}, true));
		expect(code).toBe(2);
		expect(stderr).toContain("BROKEN: ");
		expect(stderr).toContain("gh auth login");
	});
});
