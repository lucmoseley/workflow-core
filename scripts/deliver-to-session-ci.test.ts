// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { freshSandbox } from "./lib/arbiter-testkit";
import { GH_FAILING_SCRIPT, stubGhScript } from "./lib/gh-stub";
import { defineTemplate } from "./lib/git-fixture";
import type * as NotifyReport from "./lib/notify-report.js";
import { runInProcess } from "./lib/run-in-process";
import { shellQuote } from "./lib/sh-quote.mts";

const DELIVER = path.resolve(__dirname, "deliver-to-session.js");
const CHECK = path.resolve(__dirname, "check-ci-status.js");

const notify: typeof NotifyReport = createRequire(__filename)(
	"./lib/notify-report.js",
);

const sb = freshSandbox();

const repo = defineTemplate((dir) => {
	const g = (...args: string[]) =>
		execFileSync("git", args, { cwd: dir, stdio: "ignore" });
	g("init", "-q", "-b", "main");
	g("config", "user.email", "t@example.invalid");
	g("config", "user.name", "Test");
	fs.mkdirSync(path.join(dir, ".github", "workflows"), { recursive: true });
	fs.writeFileSync(
		path.join(dir, ".github", "workflows", "scheduled-checks.yml"),
		"",
	);
	g("add", "-A");
	g("commit", "-q", "-m", "init");
	g("commit", "-q", "--allow-empty", "-m", "next");
});

const NOW = "2026-08-21T21:30:00Z";
const OTHER = "0123456789abcdef0123456789abcdef01234567";
const at = (hm: string) => `2026-08-21T${hm}:00Z`;

let file: (name: string) => string;
let behind = "";

const buildCiRun = (over: Record<string, unknown> = {}) => ({
	databaseId: 200,
	headSha: OTHER,
	status: "completed",
	conclusion: "success",
	workflowName: "CI",
	event: "schedule",
	url: "https://example.invalid/200",
	createdAt: at("20:00"),
	updatedAt: at("20:10"),
	...over,
});
const sweep = (hm: string) =>
	buildCiRun({
		workflowName: "scheduled-checks",
		headSha: behind,
		createdAt: at(hm),
	});

const write = (name: string, value: unknown) =>
	fs.writeFileSync(file(name), JSON.stringify(value));
const setRuns = (runs: unknown[]) => write("runs.json", runs);
const sweepsCurrent = () =>
	write("sweeps.json", ["03:00", "09:00", "15:00", "21:00"].map(sweep));
const sweepsStale = () => write("sweeps.json", ["03:00", "09:00"].map(sweep));

const readCalls = () =>
	fs.existsSync(file("calls"))
		? fs.readFileSync(file("calls"), "utf8").trim().split("\n")
		: [];
const resetCalls = () => fs.rmSync(file("calls"), { force: true });
const readFires = () => readCalls().filter((c) => c.startsWith("workflow run"));

const deliver = (session = "mine") => {
	const r = runInProcess(DELIVER, ["--ci"], {
		env: { ...process.env, CLAUDE_CODE_SESSION_ID: session },
		cwd: sb.repo,
	});
	return { status: r.status, out: r.stdout };
};

beforeEach(() => {
	file = (name) => path.join(sb.dir, name);
	repo.instantiate(sb.repo);
	fs.mkdirSync(path.join(sb.repo, "docs"), { recursive: true });
	behind = execFileSync("git", ["rev-parse", "HEAD~1"], { cwd: sb.repo })
		.toString()
		.trim();
	vi.stubEnv("WFC_REPO_DIR", sb.repo);
	vi.stubEnv("WFC_NOW", NOW);
	vi.stubEnv("WFC_NOTIFY_PERSIST", undefined);
	write("workflows.json", [
		{
			name: "scheduled-checks",
			state: "active",
			path: ".github/workflows/scheduled-checks.yml",
		},
	]);
	setRuns([buildCiRun()]);
	sweepsCurrent();
	vi.stubEnv(
		"WFC_GH",
		stubGhScript(
			sb.dir,
			"#!/bin/sh\n" +
				`echo "$*" >> ${shellQuote(file("calls"))}\n` +
				`case "$*" in *updatedAt*) exec cat ${shellQuote(file("runs.json"))};; esac\n` +
				`[ -f ${shellQuote(file("hang"))} ] && sleep 3\n` +
				'[ "$1" = "workflow" ] && [ "$2" = "run" ] && exit 0\n' +
				'[ "$1" = "issue" ] && exec echo "[]"\n' +
				'for a in "$@"; do\n' +
				'  [ "$a" = "view" ] && exit 1\n' +
				`  [ "$a" = "workflow" ] && exec cat ${shellQuote(file("workflows.json"))}\n` +
				`  [ "$a" = "--workflow" ] && exec cat ${shellQuote(file("sweeps.json"))}\n` +
				"done\n" +
				`exec cat ${shellQuote(file("runs.json"))}\n`,
		).gh,
	);
});

describe("the CI re-check (#856)", () => {
	it("spends exactly one gh call and prints nothing while the newest run is unchanged", () => {
		setRuns([buildCiRun({ conclusion: "failure" })]);
		expect(deliver().out).toContain("CI is red");
		resetCalls();

		const again = deliver();
		expect(again.out).toBe("");
		expect(again.status).toBe(0);
		expect(readCalls()).toHaveLength(1);
	});

	it("runs the full check when the newest run changes, and prints its text", () => {
		deliver();
		setRuns([
			buildCiRun({
				databaseId: 201,
				conclusion: "failure",
				url: "https://example.invalid/201",
			}),
		]);
		resetCalls();

		const r = deliver();
		expect(r.out).toContain("▸ ci-recheck\n");
		expect(r.out).toContain("CI is red");
		expect(r.out).toContain("https://example.invalid/201");
		expect(readCalls().length).toBeGreaterThan(1);
	});

	it("prints one text once, though the run it came from changes", () => {
		sweepsStale();
		expect(deliver().out).toContain("Newest sweep is");
		setRuns([buildCiRun({ databaseId: 201 })]);
		resetCalls();

		expect(deliver().out).toBe("");
		expect(readCalls().length).toBeGreaterThan(1);
	});

	it("is silent when the newest run is green and current", () => {
		expect(deliver().out).toBe("");
	});

	it("never fires a sweep where the session-start form would", () => {
		sweepsStale();
		runInProcess(CHECK, ["--notify", "--write"], {
			env: process.env,
			cwd: sb.repo,
		});
		expect(readFires()).toHaveLength(1);
		fs.rmSync(path.join(sb.repo, ".git", ".sweep-autofire"), { force: true });
		resetCalls();

		expect(deliver().out).toContain("Newest sweep is");
		expect(readFires()).toEqual([]);
	});

	it("leaves the replay's delivery stamp unwritten", () => {
		setRuns([buildCiRun({ conclusion: "failure" })]);
		expect(deliver().out).toContain("CI is red");
		expect(fs.existsSync(path.join(notify.base(), "ci-status.notified"))).toBe(
			false,
		);
	});

	it("delivers nothing from a timed-out check, and asks again next time", () => {
		setRuns([buildCiRun({ conclusion: "failure" })]);
		fs.writeFileSync(file("hang"), "");
		vi.stubEnv("WFC_RECHECK_TIMEOUT_MS", "300");
		const timedOut = deliver();
		expect(timedOut.out).toBe("");
		expect(timedOut.status).toBe(0);

		fs.rmSync(file("hang"));
		vi.stubEnv("WFC_RECHECK_TIMEOUT_MS", undefined);
		expect(deliver().out).toContain("CI is red");
	});

	it("takes a run its own start already reported as seen, without the full check", () => {
		setRuns([buildCiRun({ conclusion: "failure" })]);
		notify.writeReport("ci-status", {
			outcome: "FAIL",
			text: "CI is red\n",
			finishedAt: at("20:30"),
			durationMs: 5000,
			owner: "mine",
		});

		expect(deliver().out).toBe("");
		expect(readCalls()).toHaveLength(1);
	});

	it.each([
		["SKIP", ""],
		["BROKEN", "this check is broken\n"],
	] as const)(
		"runs the full check where its own start's check was %s, which saw no runs (#890)",
		(outcome, text) => {
			setRuns([buildCiRun({ conclusion: "failure" })]);
			notify.writeReport("ci-status", {
				outcome,
				text,
				finishedAt: at("20:30"),
				durationMs: 5000,
				owner: "mine",
			});

			expect(deliver().out).toContain("CI is red");
		},
	);

	it("runs the full check where the start's report is another session's", () => {
		setRuns([buildCiRun({ conclusion: "failure" })]);
		notify.writeReport("ci-status", {
			outcome: "FAIL",
			text: "CI is red\n",
			finishedAt: at("20:30"),
			owner: "theirs",
		});

		expect(deliver().out).toContain("CI is red");
	});

	it("runs the full check where the run finished after its own start's check", () => {
		setRuns([buildCiRun({ conclusion: "failure", updatedAt: at("20:40") })]);
		notify.writeReport("ci-status", {
			outcome: "OK",
			finishedAt: at("20:30"),
			owner: "mine",
		});

		expect(deliver().out).toContain("CI is red");
	});

	it("prints nothing, and logs, when the gate's gh call fails", () => {
		fs.writeFileSync(process.env.WFC_GH as string, GH_FAILING_SCRIPT);
		const r = deliver();
		expect(r.out).toBe("");
		expect(r.status).toBe(0);
		expect(fs.readFileSync(sb.errorLog(), "utf8")).toContain(
			"deliver-to-session ci gate",
		);
	});

	it.each([
		["a run that is not an object", [buildCiRun(), "junk"]],
		["a run with no databaseId", [buildCiRun({ databaseId: undefined })]],
	])("reads %s as an unreadable gate, never as fewer runs", (_, runs) => {
		setRuns(runs);
		const r = deliver();
		expect(r.out).toBe("");
		expect(r.status).toBe(0);
		expect(readCalls()).toHaveLength(1);
		expect(fs.readFileSync(sb.errorLog(), "utf8")).toContain("the gate's runs");
	});

	it("records nothing seen when the check skips, so a red is not lost", () => {
		setRuns([buildCiRun({ conclusion: "failure" })]);
		vi.stubEnv("WFC_NOTIFY_BUDGET_MS", "1");
		expect(deliver().out).toBe("");

		vi.stubEnv("WFC_NOTIFY_BUDGET_MS", undefined);
		expect(deliver().out).toContain("CI is red");
	});

	it("runs the full check when an older run at the newest sha finishes red", () => {
		setRuns([
			buildCiRun({ databaseId: 201 }),
			buildCiRun({ databaseId: 200, status: "in_progress", conclusion: null }),
		]);
		deliver();
		setRuns([
			buildCiRun({ databaseId: 201 }),
			buildCiRun({ databaseId: 200, conclusion: "failure" }),
		]);

		expect(deliver().out).toContain("CI is red");
	});
});
