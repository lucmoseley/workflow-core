// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkScratchDir } from "./lib/git-fixture.ts";
import { fakeIssueBody } from "./lib/issue-body-testkit.ts";
import { runInProcess } from "./lib/run-in-process.js";
import { shellQuote } from "./lib/sh-quote.mts";
import { STAMPED_RUNS } from "./report-stale-run-stamp.js";

const SCRIPT = path.join(__dirname, "report-stale-run-stamp.js");
const DAY_MS = 86_400_000;
const NOW = "2026-11-28T06:00:00.000Z";

const [STALE_TICKET, NONE_REREAD] = STAMPED_RUNS;
if (!STALE_TICKET || !NONE_REREAD) throw new Error("two stamped runs expected");

let dir: string;
const recordFile = () => path.join(dir, "refill", ".stale-run-record.jsonl");
const stampFile = () => path.join(dir, ".claude", "none-reread-runs.jsonl");

const writeRow = (ageDays: number, file = recordFile()) => {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	const date = new Date(Date.parse(NOW) - ageDays * DAY_MS).toISOString();
	fs.appendFileSync(file, `${JSON.stringify({ date })}\n`);
};

function stubs() {
	const issueBody = fakeIssueBody(dir, "");
	const argvLog = path.join(dir, "gh-argv.log");
	const ghStub = path.join(dir, "gh");
	fs.writeFileSync(
		ghStub,
		[
			"#!/bin/sh",
			`printf '%s\\n' "$*" >> ${shellQuote(argvLog)}`,
			'if [ "$1" = "issue" ] && [ "$2" = "list" ]; then echo "[]";',
			'elif [ "$1" = "issue" ] && [ "$2" = "create" ]; then',
			"  echo https://github.com/o/r/issues/999",
			"fi",
			"exit 0",
		].join("\n"),
	);
	fs.chmodSync(ghStub, 0o755);
	const calls = () =>
		fs.existsSync(argvLog) ? fs.readFileSync(argvLog, "utf8") : "";
	return { ghStub, issueBody, calls };
}

function run(args: string[] = []) {
	const fx = stubs();
	const r = runInProcess(SCRIPT, args, {
		cwd: dir,
		env: {
			...process.env,
			HOME: dir,
			WFC_NOW: NOW,
			WFC_REPO_ROOT: dir,
			WFC_REFILL_DIR: path.join(dir, "refill"),
			WFC_GH: fx.ghStub,
			WFC_ISSUE_BODY: fx.issueBody.script,
		},
	});
	return { code: r.status, output: `${r.stdout}${r.stderr}`, calls: fx.calls };
}

beforeEach(() => {
	dir = mkScratchDir("stale-run-stamp-");
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("the stale-ticket run's stamp alarm", () => {
	it("files the alarm where no run is recorded", () => {
		const { code, output, calls } = run();
		expect(code).toBe(0);
		expect(output).toContain("no run is recorded in");
		expect(calls()).toContain("issue create");
		expect(calls()).toContain(STALE_TICKET.title);
		expect(calls()).toContain("takes:triage");
	});

	it("files the alarm where the newest row is over 2 days old", () => {
		writeRow(9);
		writeRow(3);
		writeRow(1, stampFile());
		const { code, output, calls } = run();
		expect(code).toBe(0);
		expect(output).toContain("is 3 days old");
		expect(calls()).toContain(STALE_TICKET.title);
		expect(calls()).not.toContain(NONE_REREAD.title);
	});

	it("files nothing where the newest row is inside 2 days", () => {
		writeRow(9);
		writeRow(1);
		writeRow(1, stampFile());
		const { code, output, calls } = run();
		expect(code).toBe(0);
		expect(output).toContain(
			`The record of the ${STALE_TICKET.name} is current`,
		);
		expect(calls()).not.toContain("issue create");
	});

	it("files nothing on a dry run", () => {
		writeRow(1, stampFile());
		const { code, output, calls } = run(["--dry-run"]);
		expect(code).toBe(0);
		expect(output).toContain(`The ${STALE_TICKET.name}: no run is recorded in`);
		expect(output).toContain("would file or refresh");
		expect(calls()).not.toContain("issue create");
	});
});

describe("the weekly none-reread timer's stamp alarm (#8154)", () => {
	it("files its own alarm where its newest clean run is over 14 days old", () => {
		writeRow(1);
		writeRow(15, stampFile());
		const { code, output, calls } = run();
		expect(code).toBe(0);
		expect(output).toContain("is 15 days old");
		expect(calls()).toContain(NONE_REREAD.title);
		expect(calls()).toContain("systemctl --user status none-reread.timer");
		expect(calls()).toContain("install-run-timer.js none-reread");
		expect(calls()).not.toContain(STALE_TICKET.title);
	});

	it("files its alarm where no clean run follows its install by 14 days", () => {
		writeRow(1);
		fs.mkdirSync(path.dirname(stampFile()), { recursive: true });
		const date = new Date(Date.parse(NOW) - 15 * DAY_MS).toISOString();
		fs.writeFileSync(
			stampFile(),
			`${JSON.stringify({ date, installed: true })}\n`,
		);
		const { code, output, calls } = run();
		expect(code).toBe(0);
		expect(output).toContain("15 days ago, and has not run cleanly since");
		expect(calls()).toContain(NONE_REREAD.title);
	});

	it("files nothing where its newest clean run is inside 14 days", () => {
		writeRow(1);
		writeRow(13, stampFile());
		const { code, output, calls } = run();
		expect(code).toBe(0);
		expect(output).toContain(
			`The record of the ${NONE_REREAD.name} is current`,
		);
		expect(calls()).not.toContain("issue create");
	});
});
