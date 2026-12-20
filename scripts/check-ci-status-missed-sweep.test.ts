// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	ACTIVE,
	back,
	buildAt,
	buildCiRun,
	buildSweepAt,
	check,
	runsFile,
	SWEEP_NOW,
	sb,
	setRuns,
	setSweeps,
	setWorkflows,
	stubRunsAndJobs,
} from "./lib/check-ci-status-testkit.ts";
import { stubGhScript } from "./lib/gh-stub.ts";
import { shellQuote } from "./lib/sh-quote.mts";

describe("a scheduled sweep that never fired is reported (mantahostels#1024)", () => {
	beforeEach(() => {
		setRuns([buildCiRun({ databaseId: 200, headSha: back(3) })]);
		setWorkflows(ACTIVE);
	});

	it("counts the missed slots and names each one", () => {
		setSweeps([buildSweepAt("03:00")]);

		const out = check(["--notify"], buildAt(SWEEP_NOW)).stdout;
		expect(out).toContain("2 of 3 slots in the last 24h produced no run");
		expect(out).toContain("missed 09:00 UTC, 15:00 UTC");
	});

	it("says the workflow is still active, so the reader reads it as a drop", () => {
		setSweeps([buildSweepAt("03:00")]);

		expect(check(["--notify"], buildAt(SWEEP_NOW)).stdout).toContain(
			"scheduled-checks.yml reads `active` — GitHub dropped queued runs",
		);
	});

	it("tells 3 of 3 from a partial miss, which need opposite responses", () => {
		setSweeps([buildSweepAt("03:00", { createdAt: "2026-08-20T03:00:00Z" })]);

		expect(check(["--notify"], buildAt(SWEEP_NOW)).stdout).toContain(
			"3 of 3 slots in the last 24h produced no run",
		);
	});

	it("names the newest sweep, its age and how far HEAD has moved past it", () => {
		setSweeps([buildSweepAt("03:00"), buildSweepAt("09:00")]);

		const out = check(["--notify"], buildAt(SWEEP_NOW)).stdout;
		expect(out).toContain("newest sweep 09:00 UTC, 12h 30m ago");
		expect(out).toContain("3 commit(s) behind your HEAD");
	});

	it("keeps quiet when every slot fired", () => {
		setSweeps([
			buildSweepAt("03:00"),
			buildSweepAt("09:00"),
			buildSweepAt("15:00"),
			buildSweepAt("21:00"),
		]);

		const r = check(["--notify"], buildAt(SWEEP_NOW));
		expect(r.stdout.trim()).toBe("");
		expect(r.status).toBe(0);
	});
});

describe("the grace period, and a run that was merely late (mantahostels#1024)", () => {
	beforeEach(() => {
		setRuns([buildCiRun({ databaseId: 200, headSha: back(3) })]);
		setWorkflows(ACTIVE);
	});

	const filledBefore15 = () =>
		setSweeps([
			buildSweepAt("21:00", { createdAt: "2026-08-20T21:00:00Z" }),
			buildSweepAt("03:00"),
			buildSweepAt("09:00"),
		]);

	it("says nothing about a slot that has only just passed", () => {
		filledBefore15();

		const r = check(["--notify"], buildAt("2026-08-21T15:30:00Z"));
		expect(r.stdout.trim()).toBe("");
	});

	it("holds a slot two hours past unjudged", () => {
		filledBefore15();

		expect(
			check(["--notify"], buildAt("2026-08-21T17:00:00Z")).stdout,
		).not.toContain("missed 15:00 UTC");
	});

	it("reports the same slot once the grace has run out", () => {
		filledBefore15();

		expect(
			check(["--notify"], buildAt("2026-08-21T20:01:00Z")).stdout,
		).toContain("missed 15:00 UTC");
	});

	it("counts a late run as having filled its slot, not as a miss", () => {
		setSweeps([
			buildSweepAt("03:00"),
			buildSweepAt("09:37"),
			buildSweepAt("15:00"),
			buildSweepAt("21:00"),
		]);

		expect(check(["--notify"], buildAt(SWEEP_NOW)).stdout.trim()).toBe("");
	});

	it("counts one late by almost a whole slot as having filled its slot too", () => {
		setSweeps([
			buildSweepAt("08:59"),
			buildSweepAt("09:00"),
			buildSweepAt("15:00"),
			buildSweepAt("21:00"),
		]);

		expect(check(["--notify"], buildAt(SWEEP_NOW)).stdout.trim()).toBe("");
	});

	it("judges only the last 24h, not every slot since the last green", () => {
		setSweeps([buildSweepAt("03:00", { createdAt: "2026-08-14T03:00:00Z" })]);

		expect(check(["--notify"], buildAt(SWEEP_NOW)).stdout).toContain(
			"3 of 3 slots",
		);
	});

	it("judges all four slots once the newest clears the grace", () => {
		setSweeps([buildSweepAt("03:00", { createdAt: "2026-08-14T03:00:00Z" })]);

		expect(
			check(["--notify"], buildAt("2026-08-22T02:30:00Z")).stdout,
		).toContain("4 of 4 slots");
	});
});

describe("a workflow GitHub has disabled outright (mantahostels#1024)", () => {
	beforeEach(() =>
		setRuns([buildCiRun({ databaseId: 200, headSha: back(3) })]),
	);

	it("says no sweep will fire again, and how to re-enable it", () => {
		setWorkflows([
			{
				name: "scheduled-checks",
				state: "disabled_inactivity",
				path: ".github/workflows/scheduled-checks.yml",
			},
		]);
		setSweeps([buildSweepAt("03:00"), buildSweepAt("09:00")]);

		const out = check(["--notify"], buildAt(SWEEP_NOW)).stdout;
		expect(out).toContain(
			"scheduled-checks.yml is disabled_inactivity — no sweep will fire again",
		);
		expect(out).toContain("gh workflow enable scheduled-checks.yml");
		expect(out).toContain("Newest sweep 09:00 UTC");
	});

	it("does not also report the slots that stopping it caused to be missed", () => {
		setWorkflows([
			{
				name: "scheduled-checks",
				state: "disabled_inactivity",
				path: ".github/workflows/scheduled-checks.yml",
			},
		]);
		setSweeps([buildSweepAt("03:00"), buildSweepAt("09:00")]);

		const out = check(["--notify"], buildAt(SWEEP_NOW)).stdout;
		expect(out).not.toContain("slots in the last 24h produced no run");
		expect(out).not.toContain("gh workflow run scheduled-checks.yml");
	});

	it("reports any other workflow that is not active, on one call", () => {
		setWorkflows([
			...ACTIVE,
			{
				name: "issue-card-drift",
				state: "disabled_manually",
				path: ".github/workflows/issue-card-drift.yml",
			},
		]);
		setSweeps([
			buildSweepAt("03:00"),
			buildSweepAt("09:00"),
			buildSweepAt("15:00"),
			buildSweepAt("21:00"),
		]);

		const out = check(["--notify"], buildAt(SWEEP_NOW)).stdout;
		expect(out).toContain("issue-card-drift.yml is disabled_manually");
		expect(out).toContain("gh workflow enable issue-card-drift.yml");
	});

	it("asks with --all, without which a disabled workflow is simply absent", () => {
		const argvFile = path.join(sb.dir, "argv.txt");
		vi.stubEnv(
			"WFC_GH",
			stubGhScript(
				sb.dir,
				`#!/bin/sh\necho "$@" >> ${shellQuote(argvFile)}\nfor a in "$@"; do\n  [ "$a" = "workflow" ] && exec echo '[]'\n  [ "$a" = "--workflow" ] && exec echo '[]'\ndone\nexec cat ${shellQuote(runsFile)}\n`,
			).gh,
		);

		check([], buildAt(SWEEP_NOW));
		const argv = fs.readFileSync(argvFile, "utf8");
		expect(argv).toContain("workflow list --all --json name,state,path");
		expect(argv).toContain("run list --workflow scheduled-checks.yml");
	});
});

describe("a missed slot reports the miss and offers no firing (mantahostels#2203)", () => {
	beforeEach(() => {
		setRuns([buildCiRun({ databaseId: 200, headSha: back(3) })]);
		setWorkflows(ACTIVE);
	});

	it("names the missed slots, with no command and no price beside them", () => {
		setSweeps([buildSweepAt("03:00")]);

		const out = check(["--notify"], buildAt(SWEEP_NOW)).stdout;
		expect(out).toContain("Scheduled sweeps missing: 2 of 3");
		expect(out).not.toContain("Fire one now");
		expect(out).not.toContain("gh workflow run scheduled-checks.yml");
	});

	it("says the newest sweep is red there, and which step broke", () => {
		setSweeps([
			buildSweepAt("03:00"),
			buildSweepAt("09:00", { conclusion: "failure", databaseId: 900 }),
		]);
		stubRunsAndJobs([
			{
				name: "sweep",
				conclusion: "failure",
				steps: [{ name: "npm run test", conclusion: "failure" }],
			},
		]);

		const out = check(["--notify"], buildAt(SWEEP_NOW)).stdout;
		expect(out).toContain("The newest sweep concluded failure");
		expect(out).toContain("sweep › npm run test");
	});
});

describe("what a missed sweep does to the exit code (mantahostels#1024)", () => {
	beforeEach(() => {
		setRuns([buildCiRun({ databaseId: 200, headSha: back(3) })]);
		setWorkflows(ACTIVE);
		setSweeps([buildSweepAt("03:00")]);
	});

	it("exits 0 at session start, which a hook must never be blocked by", () => {
		const r = check(["--notify"], buildAt(SWEEP_NOW));
		expect(r.stdout).toContain("Scheduled sweeps missing");
		expect(r.status).toBe(0);
	});

	it("exits 1 run by hand, saying scheduled sweeps are missing, meaning a human should look", () => {
		const r = check([], buildAt(SWEEP_NOW));
		expect(r.stderr).toContain("Scheduled sweeps missing");
		expect(r.status).toBe(1);
	});

	it("tags the finding, so a --json reader can tell it from a red run", () => {
		const out = JSON.parse(check(["--json"], buildAt(SWEEP_NOW)).stdout);
		expect(out.findings.map((f: { tag: string }) => f.tag)).toEqual([
			"SWEEP-MISSED",
		]);
	});

	it("still reports it while CI is red, counting the runs separately", () => {
		setRuns([
			buildCiRun({ databaseId: 300, headSha: back(3), conclusion: "failure" }),
		]);

		const r = check([], buildAt(SWEEP_NOW));
		expect(r.stderr).toContain("CI is red");
		expect(r.stderr).toContain("Scheduled sweeps missing");
		expect(r.stderr).toContain(
			"1 failing CI run(s) on main, plus 1 CI liveness fault(s)",
		);
	});

	it("speaks even when the red itself was already reported", () => {
		setRuns([
			buildCiRun({ databaseId: 300, headSha: back(3), conclusion: "failure" }),
		]);
		check(["--notify"], buildAt(SWEEP_NOW));

		const r = check(["--notify"], buildAt(SWEEP_NOW));
		expect(r.stdout).toContain("Scheduled sweeps missing");
		expect(r.stdout).not.toContain("CI is red on main —");
	});
});

describe("a window that straddles midnight names the day (mantahostels#1024)", () => {
	it("dates a missed slot that fell yesterday, so the list reads in order", () => {
		setRuns([buildCiRun({ databaseId: 200, headSha: back(3) })]);
		setWorkflows(ACTIVE);
		setSweeps([buildSweepAt("15:00", { createdAt: "2026-08-20T15:00:00Z" })]);

		const out = check(["--notify"], buildAt("2026-08-21T09:30:00Z")).stdout;
		expect(out).toContain("missed 20 Aug 21:00 UTC, 03:00 UTC");
	});
});
