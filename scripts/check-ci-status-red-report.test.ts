// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	back,
	bare,
	buildAt,
	buildCiRun,
	check,
	ghArgsFile,
	issueArgsFile,
	issuesFile,
	issuesPage,
	RANGE_REPO,
	type Run,
	sb,
	setRuns,
	setSweeps,
	stampPath,
	stubRunsAndJobs,
} from "./lib/check-ci-status-testkit.ts";
import { waitUntil } from "./lib/wait-for.ts";
import { LABEL, SUITE_JOB, SWEEP_NAME, TITLE } from "./report-red-suite.js";

describe("a red run says whether an open issue already covers it (#532)", () => {
	const redSweep = (over: Partial<Run> = {}) =>
		setRuns([
			buildCiRun({
				databaseId: 200,
				conclusion: "failure",
				workflowName: SWEEP_NAME,
				...over,
			}),
		]);
	const suiteJobFailed = (suite = "failure") =>
		stubRunsAndJobs([
			{
				name: `${SUITE_JOB} / Lint and tests`,
				conclusion: suite,
				steps: [{ name: "Vitest", conclusion: suite }],
			},
			{ name: "Document guards", conclusion: "success", steps: [] },
		]);
	const setIssues = (rows: { number: number; title: string }[]) =>
		fs.writeFileSync(
			issuesFile,
			issuesPage(
				rows.map((r) => ({ ...r, labels: [LABEL] })),
				{ state: "open", label: LABEL },
			),
		);
	const ticket = (answer: string) => `Ticket for ${SUITE_JOB}: ${answer}`;

	it("names the open tracking issue, asked for by the filer's own label", () => {
		redSweep();
		suiteJobFailed();
		setIssues([
			{ number: 611, title: "Some other ci-red issue" },
			{ number: 612, title: TITLE },
		]);

		const out = check(["--notify"]).stdout;
		expect(out).toContain(ticket("covered by #612"));
		expect(fs.readFileSync(issueArgsFile, "utf8")).toContain(`labels=${LABEL}`);
	});

	it("names the daily run that files a red no open issue covers (#1963)", () => {
		redSweep();
		suiteJobFailed();
		setIssues([{ number: 611, title: "Some other ci-red issue" }]);

		expect(check(["--notify"]).stdout).toContain(
			ticket(
				"no open issue covers this — the daily repo-checks run files the newest red, unless an issue was closed after it (#1963)",
			),
		);
	});

	describe("where the daily reading shows the filer did not file (#2480)", () => {
		const gitDir = path.join(RANGE_REPO, ".git");
		const manifest = path.join(RANGE_REPO, ".claude-plugin", "plugin.json");
		const reading = path.join(gitDir, ".repo-checks.json");
		const stamp = path.join(gitDir, ".red-suite-fallback");
		const log = path.join(gitDir, ".red-suite-fallback.log");
		const core = () => path.join(sb.dir, "fallback-core");
		const launchedFile = () => path.join(sb.dir, "filer-launched");
		const readAt = "2026-10-23T09:00:00Z";
		const loadFailure =
			"BROKEN: red-suite exited 2: Error: Cannot find module './lib/gone'";

		const setReading = (collectedAt: string, outcome: string) =>
			fs.writeFileSync(
				reading,
				JSON.stringify({
					collectedAt,
					jobs: outcome
						? [
								{
									job: "red-suite",
									outcome,
									summary:
										outcome === "OK" ? "OK: red-suite exited 0." : loadFailure,
								},
							]
						: [],
				}),
			);
		const filerRan = async () => {
			await waitUntil(
				"the filer to log Filed",
				() =>
					fs.existsSync(log) && fs.readFileSync(log, "utf8").includes("Filed"),
			);
			return fs.existsSync(launchedFile());
		};
		const checkAt = (iso: string) => {
			fs.rmSync(stampPath(), { force: true });
			return check(["--notify"], { ...buildAt(iso), WFC_SCRIPT_ROOT: core() });
		};

		beforeEach(() => {
			fs.mkdirSync(path.dirname(manifest), { recursive: true });
			fs.writeFileSync(manifest, JSON.stringify({ name: "workflow-core" }));
			fs.mkdirSync(path.join(core(), "scripts"), { recursive: true });
			fs.writeFileSync(
				path.join(core(), "scripts", "report-red-suite.js"),
				`require("node:fs").writeFileSync(${JSON.stringify(launchedFile())}, process.cwd());\nconsole.log("Filed https://example.invalid/issues/9");\n`,
			);
			for (const f of [reading, stamp, log, launchedFile()])
				fs.rmSync(f, { force: true });
			redSweep();
			suiteJobFailed();
		});
		afterEach(() => {
			fs.rmSync(path.dirname(manifest), { recursive: true, force: true });
			for (const f of [reading, stamp, log]) fs.rmSync(f, { force: true });
		});

		it("launches the filer from the host checkout where the reading records it BROKEN, naming the failure", async () => {
			setReading("2026-10-23T06:00:00Z", "BROKEN");

			const out = checkAt(readAt).stdout;
			expect(out).toContain(
				ticket(
					`no open issue covers this: the daily reading of 2026-10-23T06:00:00Z recorded ${loadFailure} — filing from here now, in the background; its output lands in ${log} (#2480)`,
				),
			);
			expect(await filerRan()).toBe(true);
			expect(fs.readFileSync(launchedFile(), "utf8")).toBe(RANGE_REPO);
		});

		it("launches nothing without --write (#4449)", () => {
			setReading("2026-10-23T06:00:00Z", "BROKEN");
			fs.rmSync(stampPath(), { force: true });

			const out = bare(["--notify"], {
				...buildAt(readAt),
				WFC_SCRIPT_ROOT: core(),
			}).stdout;
			expect(out).toContain(
				ticket(
					"no open issue covers this — `--write` launches the filer where the daily run did not file",
				),
			);
			expect(fs.existsSync(launchedFile())).toBe(false);
		});

		it("launches it at most once a run, however many red runs name the suite job", async () => {
			setReading("2026-10-23T06:00:00Z", "MISSING");
			setSweeps([
				{
					databaseId: 200,
					conclusion: "failure",
					workflowName: SWEEP_NAME,
					createdAt: "2026-10-23T08:00:00Z",
				},
			]);

			const out = checkAt(readAt).stdout;
			expect(out).toContain("filing from here now");
			expect(out).not.toContain("left no open issue");
			expect(await filerRan()).toBe(true);
		});

		it("shows the last launch's last line, and launches nothing, inside the hour after it", async () => {
			setReading("2026-10-23T06:00:00Z", "BROKEN");
			checkAt(readAt);
			expect(await filerRan()).toBe(true);
			fs.rmSync(launchedFile());

			const out = checkAt("2026-10-23T09:30:00Z").stdout;
			expect(out).toContain(
				`the filer launched from here at 2026-10-23T09:00:00.000Z left no open issue; its last line: Filed https://example.invalid/issues/9 (${log})`,
			);
			expect(fs.existsSync(launchedFile())).toBe(false);
		});

		it("launches it where no reading exists, or where the reading is over a day and a half old", async () => {
			expect(checkAt(readAt).stdout).toContain(
				"no daily repo-checks reading exists — filing from here now",
			);
			expect(await filerRan()).toBe(true);

			fs.rmSync(stamp);
			setReading("2026-10-21T20:00:00Z", "OK");
			expect(checkAt(readAt).stdout).toContain(
				"the daily repo-checks reading is stale (collected 2026-10-21T20:00:00Z) — filing from here now",
			);
			expect(await filerRan()).toBe(true);
		});

		it("leaves filing to the daily run where its fresh reading records the filer OK", () => {
			setReading("2026-10-22T06:00:00Z", "OK");

			expect(checkAt(readAt).stdout).toContain(
				ticket(
					"no open issue covers this — the daily repo-checks run files the newest red, unless an issue was closed after it (#1963)",
				),
			);
			expect(fs.existsSync(stamp)).toBe(false);
		});

		it("launches nothing where an open issue covers the red", () => {
			setReading("2026-10-23T06:00:00Z", "BROKEN");
			setIssues([{ number: 612, title: TITLE }]);

			expect(checkAt(readAt).stdout).toContain(ticket("covered by #612"));
			expect(fs.existsSync(stamp)).toBe(false);
		});
	});

	it("reads the runs from the code repo, not gh's default, which is the tracker (#1963)", () => {
		redSweep();
		suiteJobFailed();

		fs.mkdirSync(path.join(sb.repo, ".claude"), { recursive: true });
		fs.writeFileSync(
			path.join(sb.repo, ".claude", "workflow-core.json"),
			JSON.stringify({ tracker: "o/tracker", codeRepo: "o/code" }),
		);
		check(["--notify"], { CLAUDE_PROJECT_DIR: sb.repo });
		const runCalls = fs
			.readFileSync(ghArgsFile, "utf8")
			.split("\n")
			.filter((l) => l.startsWith("run "));
		expect(runCalls.length).toBeGreaterThan(0);
		for (const call of runCalls) expect(call).toContain("--repo o/code");
	});

	it("says no filer covers a red in any other job, and asks the tracker nothing", () => {
		redSweep();
		stubRunsAndJobs([
			{
				name: "Document guards",
				conclusion: "failure",
				steps: [{ name: "Check the doc map", conclusion: "failure" }],
			},
		]);

		expect(check(["--notify"]).stdout).toContain(
			"Ticket for Document guards: no filer covers this job",
		);
		expect(fs.existsSync(issueArgsFile)).toBe(false);
	});

	it("asks no ticket of the Suite passed aggregate, whose red restates another job's (#2414)", () => {
		redSweep();
		stubRunsAndJobs([
			{
				name: "Document guards",
				conclusion: "failure",
				steps: [{ name: "Check the doc map", conclusion: "failure" }],
			},
			{
				name: "Suite passed",
				conclusion: "failure",
				steps: [{ name: "Run", conclusion: "failure" }],
			},
		]);

		const out = check(["--notify"]).stdout;
		expect(out).toContain(
			"Ticket for Document guards: no filer covers this job",
		);
		expect(out).not.toContain("Ticket for Suite passed");
	});

	it("says no filer covers a Full suite job in a workflow the filer never runs in", () => {
		redSweep({ workflowName: "CI" });
		suiteJobFailed();

		expect(check(["--notify"]).stdout).toContain(
			`Ticket for ${SUITE_JOB} / Lint and tests: no filer covers this job`,
		);
	});

	it("says none will be filed where the filer reads the suite job as no verdict", () => {
		redSweep();
		suiteJobFailed("stale");

		expect(check(["--notify"]).stdout).toContain(
			ticket(
				"none will be filed — the filer reads this job as carrying no verdict",
			),
		);
		expect(fs.existsSync(issueArgsFile)).toBe(false);
	});

	it("says it could not ask, rather than uncovered, when the tracker will not answer", () => {
		redSweep();
		suiteJobFailed();
		fs.writeFileSync(issuesFile, "not json");

		const r = check(["--notify"]);
		expect(r.stdout).toContain(
			ticket("could not ask the tracker whether an open issue covers this"),
		);
		expect(r.status).toBe(0);
	});

	it("says it cannot tell, rather than nothing, when the job list cannot be read", () => {
		redSweep();

		const r = check(["--notify"]);
		expect(r.stdout).toContain(
			"Ticket: could not read which job failed, so cannot say whether an issue covers it",
		);
		expect(r.status).toBe(0);
	});
});

describe("a red Test file CI times job routes to cut tickets, not a bisect (#4362)", () => {
	const fileTimes = {
		name: "Test file CI times",
		conclusion: "failure",
		steps: [{ name: "Judge the last three sweeps", conclusion: "failure" }],
	};
	const verdict = {
		name: "Suite passed",
		conclusion: "failure",
		steps: [{ name: "Run", conclusion: "failure" }],
	};
	const redSweepOver = () =>
		setRuns([
			buildCiRun({
				databaseId: 300,
				headSha: back(0),
				workflowName: SWEEP_NAME,
				conclusion: "failure",
				createdAt: "2026-08-04T13:00:00Z",
			}),
			buildCiRun({
				databaseId: 200,
				headSha: back(3),
				workflowName: SWEEP_NAME,
				conclusion: "success",
				createdAt: "2026-08-04T12:00:00Z",
			}),
		]);

	it("names the per-file cut route and prints no bisect range where it is the only red", () => {
		redSweepOver();
		stubRunsAndJobs([fileTimes, verdict]);

		const out = check(["--notify"]).stdout;
		expect(out).toContain(
			'Ticket for Test file CI times: each file over the limit is a line on the one rolling ticket, "Test files over their speed budget", never a ticket of its own',
		);
		expect(out).not.toContain("no filer covers this job");
		expect(out).toContain("No bisect: each red job judges medians");
		expect(out).not.toContain("since the last green run");
		expect(out).not.toContain("gh workflow run bisect.yml");
	});

	it("routes a red Suite growth budget to cuts, with no bisect, beside the per-file job (#5137)", () => {
		redSweepOver();
		stubRunsAndJobs([
			fileTimes,
			{ ...fileTimes, name: "Suite growth budget" },
			verdict,
		]);

		const out = check(["--notify"]).stdout;
		expect(out).toContain(
			"Ticket for Suite growth budget: the slowest files are cut by measured cost (a sub-issue of #2729)",
		);
		expect(out).not.toContain("no filer covers this job");
		expect(out).toContain("No bisect: each red job judges medians");
	});

	it("still prints the bisect range where the suite is red as well", () => {
		redSweepOver();
		stubRunsAndJobs([
			{
				name: `${SUITE_JOB} / Lint and tests`,
				conclusion: "failure",
				steps: [{ name: "Vitest", conclusion: "failure" }],
			},
			fileTimes,
			verdict,
		]);

		const out = check(["--notify"]).stdout;
		expect(out).toContain("3 commit(s) since the last green run");
		expect(out).toContain(
			`gh workflow run bisect.yml -f good=${back(3)} -f bad=${back(0)}`,
		);
		expect(out).not.toContain("No bisect:");
	});

	it("bisects another workflow's red at the same sha, though the newer sweep is red on file times alone", () => {
		setRuns([
			buildCiRun({
				databaseId: 400,
				headSha: back(0),
				workflowName: SWEEP_NAME,
				conclusion: "failure",
				createdAt: "2026-08-04T14:00:00Z",
			}),
			buildCiRun({
				databaseId: 300,
				headSha: back(0),
				conclusion: "failure",
				createdAt: "2026-08-04T13:00:00Z",
			}),
			buildCiRun({
				databaseId: 200,
				headSha: back(3),
				conclusion: "success",
				createdAt: "2026-08-04T12:00:00Z",
			}),
		]);
		stubRunsAndJobs([fileTimes, verdict]);

		const out = check(["--notify"]).stdout;
		expect(out).toContain(
			`gh workflow run bisect.yml -f good=${back(3)} -f bad=${back(0)}`,
		);
		expect(out).not.toContain("No bisect:");
	});
});
