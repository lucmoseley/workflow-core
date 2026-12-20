import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeEach, vi } from "vitest";
import { freshSandbox } from "./arbiter-testkit.ts";
import { stubGhScript } from "./gh-stub.ts";
import { base as notifyBase } from "./notify-report.js";
import { runInProcess } from "./run-in-process.js";
import { shellQuote } from "./sh-quote.mts";

export const SCRIPT = path.join(__dirname, "..", "check-ci-status.js");
export const { issuesPage } = require(
	path.join(__dirname, "gh-issues-fake.js"),
);

export const sb = freshSandbox();

export const RANGE_REPO = fs.mkdtempSync(
	path.join(os.tmpdir(), "ci-status-range-"),
);

export const AUTOFIRE_MARKER = path.join(RANGE_REPO, ".git", ".sweep-autofire");

const SHAS: string[] = (() => {
	const g = (args: string[]) =>
		execFileSync("git", args, { encoding: "utf8", cwd: RANGE_REPO }).trim();
	g(["init", "-q", "-b", "main"]);
	g(["config", "user.email", "t@example.invalid"]);
	g(["config", "user.name", "Test"]);
	fs.mkdirSync(path.join(RANGE_REPO, ".github", "workflows"), {
		recursive: true,
	});
	for (const wf of ["scheduled-checks.yml", "bisect.yml"])
		fs.writeFileSync(path.join(RANGE_REPO, ".github", "workflows", wf), "");
	for (let i = 0; i <= 16; i++) {
		fs.writeFileSync(path.join(RANGE_REPO, `f${i}.txt`), String(i));
		g(["add", "-A"]);
		g(["commit", "-m", `commit number ${i}`]);
	}
	return g(["log", "--format=%H"]).split("\n");
})();

export const back = (n: number): string => {
	const sha = SHAS[n];
	if (sha === undefined)
		throw new Error(`no commit ${n} back in the range repo`);
	return sha;
};

export const BEHIND_REPO = fs.mkdtempSync(
	path.join(os.tmpdir(), "ci-status-behind-"),
);
execFileSync("git", ["clone", "-q", RANGE_REPO, BEHIND_REPO]);
execFileSync("git", ["-C", BEHIND_REPO, "checkout", "-q", "--detach", back(3)]);
afterAll(() => {
	for (const repo of [RANGE_REPO, BEHIND_REPO])
		fs.rmSync(repo, { recursive: true, force: true });
});

export const HEAD = back(0);

export const OTHER = "0123456789abcdef0123456789abcdef01234567";

const CODE_REPO = "o/sandbox-code";

// guess: far under the stub's 12 s sleep, so the call always times out, #7503
export const STUB_GH_TIMEOUT_MS = "500";

export let runsFile: string;
export let sweepsFile: string;
export let workflowsFile: string;
export let jobsFile: string;
export let issuesFile: string;
export let issueArgsFile: string;
export let ghArgsFile: string;

export const stampPath = () => path.join(notifyBase(), "ci-status.notified");

export interface Run {
	databaseId: number;
	headSha: string;
	status: string;
	conclusion: string | null;
	workflowName: string;
	event?: string;
	url: string;
	createdAt: string;
	displayTitle?: string;
}

export function buildCiRun(over: Partial<Run>): Run {
	return {
		databaseId: 100,
		headSha: OTHER,
		status: "completed",
		conclusion: "success",
		workflowName: "CI",
		url: "https://example.invalid/1",
		createdAt: "2026-08-04T12:00:00Z",
		...over,
	};
}

beforeEach(() => {
	runsFile = path.join(sb.dir, "runs.json");
	sweepsFile = path.join(sb.dir, "sweeps.json");
	workflowsFile = path.join(sb.dir, "workflows.json");
	jobsFile = path.join(sb.dir, "jobs.json");
	issuesFile = path.join(sb.dir, "issues.json");
	issueArgsFile = path.join(sb.dir, "issue-args.txt");
	ghArgsFile = path.join(sb.dir, "gh-args.txt");
	fs.rmSync(ghArgsFile, { force: true });
	for (const f of [sweepsFile, workflowsFile]) fs.writeFileSync(f, "[]");
	fs.writeFileSync(issuesFile, "[[]]");
	fs.rmSync(jobsFile, { force: true });
	fs.rmSync(issueArgsFile, { force: true });
	fs.rmSync(AUTOFIRE_MARKER, { force: true, recursive: true });
	fs.mkdirSync(path.join(sb.repo, ".claude"), { recursive: true });
	fs.writeFileSync(
		path.join(sb.repo, ".claude", "workflow-core.json"),
		JSON.stringify({ codeRepo: CODE_REPO }),
	);
	vi.stubEnv(
		"WFC_GH",
		stubGhScript(
			sb.dir,
			"#!/bin/sh\n" +
				`echo "$@" >> ${shellQuote(ghArgsFile)}\n` +
				`case "$1 $2" in "api repos/"*/issues) echo "$@" >> ${shellQuote(issueArgsFile)}; exec cat ${shellQuote(issuesFile)} ;; esac\n` +
				'for a in "$@"; do\n' +
				`  [ "$a" = "view" ] && exec cat ${shellQuote(jobsFile)}\n` +
				`  [ "$a" = "workflow" ] && exec cat ${shellQuote(workflowsFile)}\n` +
				`  [ "$a" = "--workflow" ] && exec cat ${shellQuote(sweepsFile)}\n` +
				"done\n" +
				`exec cat ${shellQuote(runsFile)}\n`,
		).gh,
	);
});

export const setRuns = (runs: Run[]) =>
	fs.writeFileSync(runsFile, JSON.stringify(runs));

export const setSweeps = (runs: Partial<Run>[]) =>
	fs.writeFileSync(sweepsFile, JSON.stringify(runs.map((r) => buildCiRun(r))));

export const setWorkflows = (
	rows: { name: string; state: string; path: string }[],
) => fs.writeFileSync(workflowsFile, JSON.stringify(rows));

export const check = (args: string[], env: Record<string, string> = {}) =>
	bare([...args, "--write"], env);
export const bare = (args: string[], env: Record<string, string>) =>
	runInProcess(SCRIPT, args, {
		env: { ...process.env, WFC_REPO_DIR: RANGE_REPO, ...env },
		cwd: sb.repo,
	});

export const buildAt = (iso: string) => ({ WFC_NOW: iso });

export const HATCH_TIME = "2026-08-20T09:30:00Z";
export const SWEEP_SOON = "2026-08-20T13:30:00Z";

export interface Step {
	name: string;
	conclusion: string | null;
}

export interface Job {
	name: string;
	conclusion: string | null;
	steps: Step[];
}

export function stubRunsAndJobs(jobs: Job[]) {
	fs.writeFileSync(jobsFile, JSON.stringify({ jobs }));
}

export const SWEEP_NOW = "2026-08-21T21:30:00Z";

export const slot = (hm: string) => `2026-08-21T${hm}:00Z`;

export const buildSweepAt = (hm: string, over: Partial<Run> = {}) => ({
	workflowName: "scheduled-checks",
	event: "schedule",
	headSha: back(3),
	createdAt: slot(hm),
	...over,
});

export const ACTIVE = [
	{
		name: "scheduled-checks",
		state: "active",
		path: ".github/workflows/scheduled-checks.yml",
	},
	{ name: "CI", state: "active", path: ".github/workflows/ci.yml" },
];
