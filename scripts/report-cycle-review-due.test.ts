// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { coreFile } from "./lib/core-path-testkit.ts";
import { stubGhScript } from "./lib/gh-stub.ts";
import { fakeIssueBody } from "./lib/issue-body-testkit.ts";
import { basisFaults, isGateHolding } from "./lib/issue-gate.js";
import { runInProcess } from "./lib/run-in-process.js";
import { shellQuote } from "./lib/sh-quote.mts";
import { LABEL, parseCycles, verdict } from "./report-cycle-review-due.js";

const SCRIPT = path.join(__dirname, "report-cycle-review-due.js");
const ISSUES_FAKE = path.join(__dirname, "lib", "gh-issues-fake.js");
const TITLE = "90-day cycle review due";

const temps: string[] = [];
afterEach(() => {
	for (const t of temps.splice(0))
		fs.rmSync(t, { recursive: true, force: true });
});

function cycle(n: number, start: string, end: string, status: string) {
	return [
		`## Cycle ${n} — ${start} → ${end}`,
		"",
		`**Status:** ${status}`,
		"",
		"**Traction goal:** ship the thing",
		"",
	].join("\n");
}

function fixture(opts: {
	log: string;
	ghIssueList: unknown;
	existingBody?: string;
	logPath?: string;
}) {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "cycle-log-"));
	temps.push(root);

	const logFile = path.join(root, opts.logPath ?? "docs/cycle-log.md");
	fs.mkdirSync(path.dirname(logFile), { recursive: true });
	fs.writeFileSync(logFile, opts.log);
	if (opts.logPath) {
		fs.mkdirSync(path.join(root, ".claude"));
		fs.writeFileSync(
			path.join(root, ".claude", "workflow-core.json"),
			JSON.stringify({ cycleLogPath: opts.logPath }),
		);
	}

	const issueBody = fakeIssueBody(root, opts.existingBody);

	const argvLog = path.join(root, "gh-argv.log");
	const ghStub = stubGhScript(
		root,
		[
			"#!/bin/sh",
			`printf '%s\\n' "$*" >> ${shellQuote(argvLog)}`,
			'if [ "$1" = "api" ]; then',
			`  exec node ${shellQuote(ISSUES_FAKE)} ${shellQuote(path.join(root, "issues.json"))} "$@"`,
			'elif [ "$1" = "issue" ] && [ "$2" = "view" ]; then',
			`  cat ${shellQuote(issueBody.bodyFile)}`,
			'elif [ "$1" = "issue" ] && [ "$2" = "create" ]; then',
			"  echo https://github.com/o/r/issues/999",
			"fi",
			"exit 0",
		].join("\n"),
	).gh;
	fs.writeFileSync(
		path.join(root, "issues.json"),
		JSON.stringify(
			(opts.ghIssueList as object[]).map((r) => ({ labels: [LABEL], ...r })),
		),
	);

	return { root, ghStub, argvLog, issueBody };
}

function run(
	fx: ReturnType<typeof fixture>,
	today: string,
	args: string[] = [],
) {
	const r = runInProcess(SCRIPT, args, {
		cwd: fx.root,
		env: {
			...process.env,
			WFC_GH: fx.ghStub,
			WFC_ISSUE_BODY: fx.issueBody.script,
			CYCLE_TODAY: today,
			CLAUDE_PROJECT_DIR: fx.root,
		},
	});
	return { code: r.status, output: `${r.stdout}${r.stderr}` };
}

const ghCalls = (fx: ReturnType<typeof fixture>): string =>
	fs.existsSync(fx.argvLog) ? fs.readFileSync(fx.argvLog, "utf8") : "";

describe("the scheduled 90-day cycle trigger", () => {
	it("files nothing, and touches gh not at all, while the cycle is still running", () => {
		const fx = fixture({
			log: cycle(3, "2026-08-01", "2026-10-30", "open"),
			ghIssueList: [],
		});

		const { code, output } = run(fx, "2026-09-15");
		expect(code).toBe(0);
		expect(output).toContain("runs to 2026-10-30");
		expect(ghCalls(fx)).toBe("");
	});

	it("stays silent on the cycle's final day", () => {
		const fx = fixture({
			log: cycle(3, "2026-08-01", "2026-10-30", "open"),
			ghIssueList: [],
		});

		expect(ghCalls(fx)).toBe("");
		expect(run(fx, "2026-10-30").code).toBe(0);
		expect(ghCalls(fx)).toBe("");
	});

	it("files the review issue once the end date has passed", () => {
		const fx = fixture({
			log: cycle(3, "2026-08-01", "2026-10-30", "open"),
			ghIssueList: [],
		});

		const { code, output } = run(fx, "2026-10-31");
		expect(code).toBe(0);
		const calls = ghCalls(fx);
		expect(calls).toContain("issue create");
		expect(calls).toContain(TITLE);
		expect(calls).toContain("Cycle 3 ended 2026-10-30");
		expect(output).toContain("issues/999");
	});

	it("labels the issue it files takes:wayfinder (lucmoseley/mantahostels#470)", () => {
		const fx = fixture({
			log: cycle(3, "2026-08-01", "2026-10-30", "open"),
			ghIssueList: [],
		});

		run(fx, "2026-10-31");
		expect(ghCalls(fx)).toContain("takes:wayfinder");
	});

	it("skips by name, filing nothing, on a log that declares no cycle yet (#395)", () => {
		const fx = fixture({
			log: "# Cycle log\n\nNothing declared yet.\n",
			ghIssueList: [],
		});

		const { code, output } = run(fx, "2026-10-31");
		expect(code).toBe(0);
		expect(output).toContain("SKIP: docs/cycle-log.md declares no cycle yet");
		expect(output).not.toContain("No cycle declared");
		expect(ghCalls(fx)).toBe("");
	});

	it("files when every declared cycle is closed, rather than staying silent (lucmoseley/mantahostels#1034)", () => {
		const fx = fixture({
			log: cycle(3, "2026-08-01", "2026-10-30", "closed"),
			ghIssueList: [],
		});

		run(fx, "2026-09-15");
		expect(ghCalls(fx)).toContain("No 90-day cycle is declared");
	});

	it("names both when two cycles are marked open", () => {
		const fx = fixture({
			log: `${cycle(4, "2026-11-01", "2027-01-30", "open")}\n${cycle(3, "2026-08-01", "2026-10-30", "open")}`,
			ghIssueList: [],
		});

		const { output } = run(fx, "2026-09-15");
		expect(output).toContain("ambiguous");
		const calls = ghCalls(fx);
		expect(calls).toContain("Cycle 4");
		expect(calls).toContain("Cycle 3");
	});

	it("does not re-file while a tracking issue is already open", () => {
		const fx = fixture({
			log: cycle(3, "2026-08-01", "2026-10-30", "open"),
			ghIssueList: [{ number: 42, title: TITLE }],
		});

		const { code, output } = run(fx, "2026-10-31");
		expect(code).toBe(0);
		expect(ghCalls(fx)).not.toContain("issue create");
		expect(output).toContain("#42");
	});

	it("refreshes the open issue's body through issue-body.js", () => {
		const fx = fixture({
			log: cycle(3, "2026-08-01", "2026-10-30", "open"),
			ghIssueList: [{ number: 42, title: TITLE }],
			existingBody: "a body from an earlier sweep",
		});

		run(fx, "2026-10-31");
		expect(fx.issueBody.calls()).toEqual([
			expect.stringContaining("replace 42"),
		]);
	});

	it("leaves the body alone when it already says the right thing", () => {
		const fx = fixture({
			log: cycle(3, "2026-08-01", "2026-10-30", "open"),
			ghIssueList: [{ number: 42, title: TITLE }],
			existingBody: "a body from an earlier sweep",
		});
		run(fx, "2026-10-31");
		fx.issueBody.clearCalls();

		const { output } = run(fx, "2026-10-31");
		expect(fx.issueBody.calls()).toEqual([]);
		expect(output).toContain("current");
	});

	it("raises rather than filing when a cycle carries no status line", () => {
		const fx = fixture({
			log: "## Cycle 3 — 2026-08-01 → 2026-10-30\n\n**Traction goal:** ship it\n",
			ghIssueList: [],
		});

		const { code, output } = run(fx, "2026-10-31");
		expect(code).not.toBe(0);
		expect(output).toContain("**Status:**");
		expect(ghCalls(fx)).toBe("");
	});

	it("raises on a cycle heading it cannot read, and makes no gh call", () => {
		const fx = fixture({
			log: "## Cycle 3 -- 2026-08-01 to 2026-10-30\n\n**Status:** open\n",
			ghIssueList: [],
		});

		const { code, output } = run(fx, "2026-10-31");
		expect(code).not.toBe(0);
		expect(output).toContain("not a readable cycle heading");
		expect(ghCalls(fx)).toBe("");
	});

	it("reads the log at the host's declared cycleLogPath (#438)", () => {
		const fx = fixture({
			log: cycle(1, "2026-09-01", "2026-11-29", "open"),
			ghIssueList: [],
			logPath: "docs/machinery/cycle-log.md",
		});

		const { code, output } = run(fx, "2026-09-26");
		expect(code).toBe(0);
		expect(output).not.toContain("SKIP");
		expect(output).toContain("Cycle 1 runs to 2026-11-29");
		expect(ghCalls(fx)).toBe("");
	});

	it("names the declared cycleLogPath when the log there is missing (#438)", () => {
		const fx = fixture({
			log: "",
			ghIssueList: [],
			logPath: "docs/machinery/cycle-log.md",
		});
		fs.rmSync(path.join(fx.root, "docs", "machinery", "cycle-log.md"));

		const { code, output } = run(fx, "2026-10-31");
		expect(code).toBe(0);
		expect(output).toContain(
			"SKIP: no cycle log at docs/machinery/cycle-log.md yet",
		);
		expect(ghCalls(fx)).toBe("");
	});

	it("skips by name, filing nothing, when there is no log at all", () => {
		const fx = fixture({ log: "", ghIssueList: [] });
		fs.rmSync(path.join(fx.root, "docs", "cycle-log.md"));

		const { code, output } = run(fx, "2026-10-31");
		expect(code).toBe(0);
		expect(output).toContain("SKIP: no cycle log at docs/cycle-log.md yet");
		expect(ghCalls(fx)).toBe("");
	});
});

describe("the command line", () => {
	const overdue = () =>
		fixture({
			log: cycle(3, "2026-08-01", "2026-10-30", "open"),
			ghIssueList: [],
		});

	it("prints usage on --help and -h, exits 0, and calls gh not at all", () => {
		for (const flag of ["--help", "-h"]) {
			const fx = overdue();

			const { code, output } = run(fx, "2026-11-15", [flag]);
			expect(code).toBe(0);
			expect(output).toContain(
				`usage: node ${coreFile("scripts/report-cycle-review-due.js")}`,
			);
			expect(ghCalls(fx)).toBe("");
		}
	});

	it("refuses an unknown argument, naming it and the usage, exits non-zero, and calls gh not at all", () => {
		const fx = overdue();

		const { code, output } = run(fx, "2026-11-15", ["--dry-run"]);
		expect(code).toBe(2);
		expect(output).toContain("unknown flag: --dry-run");
		expect(output).toContain(
			`usage: node ${coreFile("scripts/report-cycle-review-due.js")}`,
		);
		expect(ghCalls(fx)).toBe("");
	});
});

describe("the founder's pause line (#6063)", () => {
	const Log = "docs/cycle-log.md";
	const Pause = "**Paused:** 2026-11-30 — re-ask 2027-01-17 — #4029 Q1";
	const closed = cycle(1, "2026-09-01", "2026-11-29", "closed");
	const log = (...parts: string[]) => parts.join("\n");
	const read = (text: string, today: string) =>
		verdict(parseCycles(text, Log), today);
	const written = (text: string, today: string) => {
		const fx = fixture({
			log: text,
			ghIssueList: [{ number: 42, title: TITLE }],
			existingBody: "a body from an earlier sweep",
		});
		const r = run(fx, today);
		expect(r.code).toBe(0);
		return { ...r, fx, body: fx.issueBody.body() };
	};

	it("reads no pause where the log carries none", () => {
		expect(parseCycles(closed, Log).pause).toBeNull();
		expect(read(closed, "2026-12-01").kind).toBe("undeclared");
	});

	it("reads the pause's date, re-ask date and round", () => {
		expect(
			parseCycles(log("## Pause", "", Pause, "", closed), Log).pause,
		).toEqual({ since: "2026-11-30", reask: "2027-01-17", round: "#4029 Q1" });
	});

	it("reads a round on another repo's tracker", () => {
		const other = Pause.replace("#4029", "lucmoseley/mantahostels#4029");
		expect(parseCycles(log(other, closed), Log).pause?.round).toBe(
			"lucmoseley/mantahostels#4029 Q1",
		);
	});

	it("is paused, not undeclared, before the re-ask date", () => {
		expect(read(log(Pause, closed), "2027-01-16").kind).toBe("paused");
	});

	it("falls back to undeclared on and after the re-ask date", () => {
		expect(read(log(Pause, closed), "2027-01-17").kind).toBe("undeclared");
		expect(read(log(Pause, closed), "2027-02-01").kind).toBe("undeclared");
	});

	it("is a contradiction when a cycle is open beside the pause line", () => {
		const open = cycle(2, "2026-12-01", "2027-02-28", "open");
		expect(read(log(Pause, open, closed), "2026-12-15").kind).toBe(
			"contradicted",
		);
		const text = written(log(Pause, open, closed), "2026-12-15").body;
		expect(text).toContain(
			"A cycle is open while the business is marked paused",
		);
		expect(text).toContain("## Cycle 2 — 2026-12-01 → 2027-02-28");
	});

	it("refuses a second pause line, naming the spelling", () => {
		expect(() => parseCycles(log(Pause, Pause, closed), Log)).toThrow(
			/second pause line.*\*\*Paused:\*\* YYYY-MM-DD — re-ask YYYY-MM-DD/,
		);
	});

	it.each([
		["no round", "**Paused:** 2026-11-30 — re-ask 2027-01-17"],
		["no re-ask date", "**Paused:** 2026-11-30 — #4029 Q1"],
		["a round with no Q", "**Paused:** 2026-11-30 — re-ask 2027-01-17 — #4029"],
		[
			"hyphens for dashes",
			"**Paused:** 2026-11-30 - re-ask 2027-01-17 - #4029 Q1",
		],
	])("refuses a pause line with %s, naming the spelling", (_, line) => {
		expect(() => parseCycles(log(line, closed), Log)).toThrow(
			/not a readable pause line.*re-ask YYYY-MM-DD — <owner>#<n> Q<k>/,
		);
	});

	it("refuses a pause line inside a cycle section", () => {
		expect(() => parseCycles(log(closed, Pause), Log)).toThrow(
			/inside a cycle section/,
		);
	});

	it("reads no pause line inside a fence", () => {
		const fenced = log("```markdown", Pause, "```", closed);
		expect(parseCycles(fenced, Log).pause).toBeNull();
	});

	describe("the paused body", () => {
		const text = () => written(log(Pause, closed), "2026-12-01").body;

		it("gates the issue until the re-ask date, with the round as its basis", () => {
			expect(text()).toContain(
				"**Gated until:** 2027-01-17 — the founder paused the business on 2026-11-30; ask whether it has resumed on this date\n**Gate basis:** re-ask date 2027-01-17 set by the founder at #4029 Q1",
			);
			expect(isGateHolding(text(), Date.parse("2026-12-01T12:00:00Z"))).toBe(
				true,
			);
		});

		it("passes the gate-basis patterns issue-body.js refuses on", () => {
			expect(basisFaults(text(), 42)).toEqual([]);
		});
	});

	it("names the pause and its round in the undeclared body once the re-ask date comes", () => {
		const text = written(log(Pause, closed), "2027-01-17").body;
		expect(text).toContain("## No 90-day cycle is declared");
		expect(text).toContain(
			"The founder paused the business on 2026-11-30, and #4029 Q1 set 2027-01-17",
		);
		expect(text).not.toContain("**Gated until:**");
	});

	it("refreshes the open issue with the gated body while paused", () => {
		const { output, fx } = written(log(Pause, closed), "2026-12-01");
		expect(output).toContain("Business paused");
		expect(fx.issueBody.calls()).toEqual([
			expect.stringContaining("replace 42"),
		]);
		expect(ghCalls(fx)).not.toContain("issue create");
	});

	it.each([
		[
			"a date no calendar has",
			"**Paused:** 2026-11-30 — re-ask 2027-02-30 — #4029 Q1",
			/2027-02-30, which is no calendar date/,
		],
		[
			"a re-ask date before the pause",
			"**Paused:** 2026-11-30 — re-ask 2026-11-01 — #4029 Q1",
			/no later than its pause date/,
		],
		[
			"a re-ask date on the pause date",
			"**Paused:** 2026-11-30 — re-ask 2026-11-30 — #4029 Q1",
			/no later than its pause date/,
		],
	])("refuses a pause line with %s", (_, line, why) => {
		expect(() => parseCycles(log(line, closed), Log)).toThrow(why);
	});
});
