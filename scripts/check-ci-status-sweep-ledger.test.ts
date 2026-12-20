// @vitest-environment node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import {
	ACTIVE,
	back,
	buildAt,
	buildCiRun,
	buildSweepAt,
	check,
	ghArgsFile,
	issuesFile,
	issuesPage,
	jobsFile,
	RANGE_REPO,
	type Run,
	SWEEP_NOW,
	setRuns,
	setSweeps,
	setWorkflows,
	stubRunsAndJobs,
	sweepsFile,
	workflowsFile,
} from "./lib/check-ci-status-testkit.ts";
import { LABEL, SUITE_JOB, TITLE } from "./report-red-suite.js";

describe("an established red sweep is reported (mantahostels#2203)", () => {
	beforeEach(() => {
		setRuns([buildCiRun({ databaseId: 200, headSha: back(3) })]);
		setWorkflows(ACTIVE);
		stubRunsAndJobs([
			{
				name: "sweep",
				conclusion: "failure",
				steps: [{ name: "npm run test", conclusion: "failure" }],
			},
		]);
	});

	const allFour = (over: Partial<Run> = {}) =>
		setSweeps([
			buildSweepAt("03:00"),
			buildSweepAt("09:00"),
			buildSweepAt("15:00"),
			buildSweepAt("21:00", over),
		]);

	it("names the red and the failing job › step on the green-CI path", () => {
		allFour({ conclusion: "failure", databaseId: 900 });

		const out = check([], buildAt(SWEEP_NOW)).stderr;
		expect(out).toContain("The newest sweep concluded failure");
		expect(out).toContain("firing another tests the same tree");
		expect(out).toContain("sweep › npm run test");
	});

	it("says whether the red sweep is ticketed (#532)", () => {
		allFour({ conclusion: "failure", databaseId: 900 });
		stubRunsAndJobs([
			{
				name: SUITE_JOB,
				conclusion: "failure",
				steps: [{ name: "npm run test", conclusion: "failure" }],
			},
		]);
		fs.writeFileSync(
			issuesFile,
			issuesPage([{ number: 612, title: TITLE, labels: [LABEL] }], {
				state: "open",
				label: LABEL,
			}),
		);

		expect(check([], buildAt(SWEEP_NOW)).stderr).toContain(
			`  Ticket for ${SUITE_JOB}: covered by #612`,
		);
	});

	it("says nothing about a red when the newest sweep passed", () => {
		allFour();

		expect(check([], buildAt(SWEEP_NOW)).stderr).not.toContain(
			"The newest sweep concluded",
		);
	});

	it("reports a verdict GitHub spells some other way, not just failure", () => {
		allFour({ conclusion: "timed_out", databaseId: 900 });

		expect(check([], buildAt(SWEEP_NOW)).stderr).toContain(
			"The newest sweep concluded timed_out",
		);
	});

	it("holds its tongue on a cancelled sweep, which failed nothing", () => {
		allFour({ conclusion: "cancelled", databaseId: 900 });

		expect(check([], buildAt(SWEEP_NOW)).stderr).not.toContain(
			"The newest sweep concluded",
		);
	});

	it("degrades to naming the red when the steps cannot be read", () => {
		allFour({ conclusion: "failure", databaseId: 900 });
		fs.rmSync(jobsFile);

		const out = check([], buildAt(SWEEP_NOW)).stderr;
		expect(out).toContain("The newest sweep concluded failure");
		expect(out).toContain("could not read which step failed");
	});

	it("links the red run, so the reader can open it", () => {
		allFour({ conclusion: "failure", databaseId: 900 });

		expect(check([], buildAt(SWEEP_NOW)).stderr).toContain(
			"https://example.invalid/1",
		);
	});

	it("says so when the run names no failing step at all", () => {
		allFour({ conclusion: "failure", databaseId: 900 });
		stubRunsAndJobs([]);

		expect(check([], buildAt(SWEEP_NOW)).stderr).toContain(
			"the run reports no failing step",
		);
	});

	it("still names the red when GitHub has disabled the workflow", () => {
		setWorkflows([
			{
				name: "scheduled-checks",
				state: "disabled_inactivity",
				path: ".github/workflows/scheduled-checks.yml",
			},
		]);
		allFour({ conclusion: "failure", databaseId: 900 });

		const out = check([], buildAt(SWEEP_NOW)).stderr;
		expect(out).toContain("gh workflow enable scheduled-checks.yml");
		expect(out).toContain("The newest sweep concluded failure");
	});

	it("prints it once when a missed slot has already said it", () => {
		setSweeps([
			buildSweepAt("03:00"),
			buildSweepAt("09:00", { conclusion: "failure", databaseId: 900 }),
		]);

		const out = check([], buildAt(SWEEP_NOW)).stderr;
		expect(out.split("The newest sweep concluded").length - 1).toBe(1);
	});
});

describe("the sweep ledger prints on demand even when healthy (mantahostels#1024)", () => {
	beforeEach(() => {
		setRuns([buildCiRun({ databaseId: 200, headSha: back(3) })]);
		setWorkflows(ACTIVE);
	});

	const healthy = () =>
		setSweeps([
			buildSweepAt("03:00"),
			buildSweepAt("09:00"),
			buildSweepAt("15:00"),
			buildSweepAt("21:00"),
		]);

	it("states the count, so a dead detector is not mistaken for a live one", () => {
		healthy();

		const out = check([], buildAt(SWEEP_NOW)).stderr;
		expect(out).toContain(
			"Sweep ledger: 3 of 3 judgeable slots fired in the last 24h",
		);
		expect(out).toContain("newest sweep 21:00 UTC, 30m ago");
	});

	it("keeps it off the session-start path, which means only 'something is red'", () => {
		healthy();

		expect(check(["--notify"], buildAt(SWEEP_NOW)).stdout.trim()).toBe("");
	});

	it("says the ledger is unreadable rather than claiming a miss", () => {
		fs.rmSync(sweepsFile);

		const out = check([], buildAt(SWEEP_NOW)).stderr;
		expect(out).toContain("Sweep ledger unreadable");
		expect(out).not.toContain("produced no run");
	});

	it("judges no slot when the workflow has never run at all", () => {
		setSweeps([]);

		const out = check([], buildAt(SWEEP_NOW)).stderr;
		expect(out).toContain("no scheduled-checks.yml run on record yet");
		expect(out).not.toContain("produced no run");
	});
});

describe("what fills a slot, and what merely covers the tree (mantahostels#1024)", () => {
	beforeEach(() => {
		setRuns([buildCiRun({ databaseId: 200, headSha: back(3) })]);
		setWorkflows(ACTIVE);
	});

	it("does not let a hand-fired sweep fill the slot it was fired over", () => {
		setSweeps([
			buildSweepAt("03:00"),
			buildSweepAt("09:00"),
			buildSweepAt("16:00", { event: "workflow_dispatch" }),
		]);

		const out = check(["--notify"], buildAt(SWEEP_NOW)).stdout;
		expect(out).toContain("missed 15:00 UTC");
	});

	it("lets a dispatch titled for the slot fill it, and says so (#4447)", () => {
		setSweeps([
			buildSweepAt("03:00"),
			buildSweepAt("09:00"),
			buildSweepAt("20:10", {
				event: "workflow_dispatch",
				displayTitle: "sweep slot 2026-08-21T15:00Z",
			}),
		]);

		expect(check(["--notify"], buildAt(SWEEP_NOW)).stdout).not.toContain(
			"missed",
		);
		expect(check([], buildAt(SWEEP_NOW)).stderr).toContain(
			"Sweep ledger: 3 of 3 judgeable slots fired in the last 24h (1 by slot repair)",
		);
	});

	it("judges slots off main's runs alone, which the lander's pushes cannot crowd out (#4447)", () => {
		setSweeps([
			buildSweepAt("03:00"),
			buildSweepAt("09:00"),
			buildSweepAt("15:00"),
		]);
		fs.writeFileSync(ghArgsFile, "");

		check(["--notify"], buildAt(SWEEP_NOW));
		const ledgerReads = fs
			.readFileSync(ghArgsFile, "utf8")
			.split("\n")
			.filter((l) => l.includes("--workflow") && l.includes("--branch main"));
		expect(ledgerReads).toHaveLength(1);
	});

	it("does not let a dispatch titled for another slot fill this one (#4447)", () => {
		setSweeps([
			buildSweepAt("03:00"),
			buildSweepAt("09:00"),
			buildSweepAt("20:10", {
				event: "workflow_dispatch",
				displayTitle: "sweep slot 2026-08-21T09:00Z",
			}),
		]);

		expect(check(["--notify"], buildAt(SWEEP_NOW)).stdout).toContain(
			"missed 15:00 UTC",
		);
	});

	it("does not let a push run fill a slot either (#1994)", () => {
		setSweeps([
			buildSweepAt("03:00"),
			buildSweepAt("09:00"),
			buildSweepAt("15:10", { event: "push" }),
		]);

		const out = check(["--notify"], buildAt(SWEEP_NOW)).stdout;
		expect(out).toContain("missed 15:00 UTC");
	});

	it("still reads that hand-fired run as the newest coverage there is", () => {
		setSweeps([
			buildSweepAt("03:00"),
			buildSweepAt("19:30", { event: "workflow_dispatch", headSha: back(1) }),
		]);

		const out = check(["--notify"], buildAt(SWEEP_NOW)).stdout;
		expect(out).toContain("newest sweep 19:30 UTC");
		expect(out).toContain("1 commit(s) behind your HEAD");
	});
});

describe("the ledger says what it could not see (mantahostels#1024)", () => {
	beforeEach(() =>
		setRuns([buildCiRun({ databaseId: 200, headSha: back(3) })]),
	);

	it("does not count a slot still inside its grace as one that failed to fire", () => {
		setWorkflows(ACTIVE);
		setSweeps([
			buildSweepAt("21:00", { createdAt: "2026-08-20T21:00:00Z" }),
			buildSweepAt("03:00"),
			buildSweepAt("09:00"),
		]);

		const out = check([], buildAt("2026-08-21T15:30:00Z")).stderr;
		expect(out).toContain("3 of 3 judgeable slots fired");
		expect(out).toContain("1 still inside its grace");
	});

	it("says so when it could not read whether a workflow is disabled", () => {
		fs.rmSync(workflowsFile);
		setSweeps([
			buildSweepAt("03:00"),
			buildSweepAt("09:00"),
			buildSweepAt("15:00"),
			buildSweepAt("21:00"),
		]);

		expect(check([], buildAt(SWEEP_NOW)).stderr).toContain(
			"Workflow states unreadable",
		);
	});

	it("does not claim no sweep ever ran when gh merely refused the query", () => {
		setWorkflows([
			{
				name: "scheduled-checks",
				state: "disabled_inactivity",
				path: ".github/workflows/scheduled-checks.yml",
			},
		]);
		fs.rmSync(sweepsFile);

		const out = check(["--notify"], buildAt(SWEEP_NOW)).stdout;
		expect(out).toContain("disabled_inactivity");
		expect(out).not.toContain("No sweep has ever run");
		expect(out).toContain("GitHub would not say when the last sweep was");
	});
});

describe("every `gh workflow` line says who can actually run it (mantahostels#1069)", () => {
	const qualifier =
		"any session — a 403 here means the PAT lost Actions: write";

	it("qualifies re-enabling the sweep workflow GitHub stopped", () => {
		setRuns([buildCiRun({ databaseId: 200, headSha: back(3) })]);
		setWorkflows([
			{
				name: "scheduled-checks",
				state: "disabled_inactivity",
				path: ".github/workflows/scheduled-checks.yml",
			},
		]);
		setSweeps([buildSweepAt("03:00")]);

		expect(check(["--notify"], buildAt(SWEEP_NOW)).stdout).toContain(
			`Re-enable (${qualifier}): gh workflow enable scheduled-checks.yml`,
		);
	});

	it("qualifies re-enabling any other stopped workflow", () => {
		setRuns([buildCiRun({ databaseId: 200, headSha: back(3) })]);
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

		expect(check(["--notify"], buildAt(SWEEP_NOW)).stdout).toContain(
			`Re-enable (${qualifier}): gh workflow enable issue-card-drift.yml`,
		);
	});
});

describe("an adopter whose tree has no sweep workflow is never judged on one (#403)", () => {
	const noSweepRepo = fs.mkdtempSync(
		path.join(os.tmpdir(), "ci-status-nosweep-"),
	);
	const g = (args: string[]) =>
		execFileSync("git", ["-C", noSweepRepo, ...args]);
	execFileSync("git", ["clone", "-q", RANGE_REPO, noSweepRepo]);
	g(["rm", "-q", ".github/workflows/scheduled-checks.yml"]);
	g([
		"-c",
		"user.email=t@example.invalid",
		"-c",
		"user.name=Test",
		"commit",
		"-q",
		"-m",
		"cut the sweep",
	]);
	const marker = path.join(noSweepRepo, ".git", ".sweep-autofire");
	const checkNoSweep = (args: string[]) =>
		check(args, { WFC_REPO_DIR: noSweepRepo, ...buildAt(SWEEP_NOW) });

	beforeEach(() => {
		fs.rmSync(marker, { force: true });
		setRuns([buildCiRun({ databaseId: 200, headSha: back(3) })]);
		setSweeps([buildSweepAt("03:00")]);
	});

	it("fires on the same history where the tree still has the file", () => {
		setWorkflows(ACTIVE);

		expect(check(["--notify"], buildAt(SWEEP_NOW)).stdout).toContain(
			"Fired one automatically",
		);
	});

	it("fires nothing, writes no marker and says nothing under --notify", () => {
		setWorkflows(ACTIVE);

		const r = checkNoSweep(["--notify"]);
		expect(r.stdout.trim()).toBe("");
		expect(r.status).toBe(0);
		expect(fs.existsSync(marker)).toBe(false);
	});

	it("does not ask to re-enable a sweep workflow GitHub has disabled", () => {
		setWorkflows([
			{
				name: "scheduled-checks",
				state: "disabled_manually",
				path: ".github/workflows/scheduled-checks.yml",
			},
		]);

		expect(checkNoSweep(["--notify"]).stdout).not.toContain(
			"scheduled-checks.yml",
		);
	});

	it("still reports another workflow that is disabled", () => {
		setWorkflows([
			{
				name: "CI",
				state: "disabled_manually",
				path: ".github/workflows/ci.yml",
			},
		]);

		expect(checkNoSweep(["--notify"]).stdout).toContain(
			"ci.yml is disabled_manually",
		);
	});

	it("says on demand why no ledger is kept", () => {
		setWorkflows(ACTIVE);

		const r = checkNoSweep([]);
		expect(r.stderr).toContain(
			"no .github/workflows/scheduled-checks.yml in this tree",
		);
		expect(r.stderr).not.toContain("Scheduled sweeps missing");
		expect(r.stderr).not.toContain("next sweep is");
		expect(r.status).toBe(0);
	});
});
