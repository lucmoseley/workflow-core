// @vitest-environment node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
	back,
	buildCiRun,
	check,
	OTHER,
	RANGE_REPO,
	setRuns,
	setWorkflows,
	stubRunsAndJobs,
} from "./lib/check-ci-status-testkit.ts";

describe("the commit range back to the last green run (mantahostels#945)", () => {
	it("counts the commits and lists each one with its files", () => {
		const bad = back(0);
		const good = back(3);
		setRuns([
			buildCiRun({
				databaseId: 300,
				headSha: bad,
				conclusion: "failure",
				createdAt: "2026-08-04T13:00:00Z",
			}),
			buildCiRun({
				databaseId: 200,
				headSha: good,
				conclusion: "success",
				createdAt: "2026-08-04T12:00:00Z",
			}),
		]);

		const out = check(["--notify"]).stdout;
		expect(out).toContain("3 commit(s) since the last green run");
		expect(out).toContain(`${good.slice(0, 7)}..${bad.slice(0, 7)}`);
		expect(out).toContain(back(1).slice(0, 7));
	});

	it("hands over the bisect command, with full shas on both ends", () => {
		const bad = back(0);
		const good = back(3);
		setRuns([
			buildCiRun({
				databaseId: 300,
				headSha: bad,
				conclusion: "failure",
				createdAt: "2026-08-04T13:00:00Z",
			}),
			buildCiRun({
				databaseId: 200,
				headSha: good,
				conclusion: "success",
				createdAt: "2026-08-04T12:00:00Z",
			}),
		]);

		expect(check(["--notify"]).stdout).toContain(
			`gh workflow run bisect.yml -f good=${good} -f bad=${bad}`,
		);
	});

	it("takes the last green of the SAME workflow, not of any workflow", () => {
		const bad = back(0);
		setRuns([
			buildCiRun({
				databaseId: 300,
				headSha: bad,
				workflowName: "scheduled-checks",
				conclusion: "failure",
				createdAt: "2026-08-04T14:00:00Z",
			}),
			buildCiRun({
				databaseId: 250,
				headSha: back(1),
				workflowName: "Dependency Graph",
				conclusion: "success",
				createdAt: "2026-08-04T13:00:00Z",
			}),
			buildCiRun({
				databaseId: 200,
				headSha: back(3),
				workflowName: "scheduled-checks",
				conclusion: "success",
				createdAt: "2026-08-04T12:00:00Z",
			}),
		]);

		expect(check(["--notify"]).stdout).toContain(
			"3 commit(s) since the last green run",
		);
	});

	it("says there is nothing to bisect when the range is empty", () => {
		setRuns([
			buildCiRun({
				databaseId: 300,
				headSha: back(0),
				conclusion: "failure",
				createdAt: "2026-08-04T13:00:00Z",
			}),
			buildCiRun({
				databaseId: 200,
				headSha: back(0),
				conclusion: "success",
				createdAt: "2026-08-04T12:00:00Z",
			}),
		]);

		const out = check(["--notify"]).stdout;
		expect(out).toContain("No commits between the last green run");
		expect(out).toContain("flakiness");
	});

	it("names the query for the green sha when none is inside the window", () => {
		setRuns([
			buildCiRun({ databaseId: 200, headSha: back(0), conclusion: "failure" }),
		]);

		const out = check(["--notify"]).stdout;
		expect(out).toContain("No green CI run inside the last 50");
		expect(out).toContain("--status success --limit 1 --json headSha");
	});

	it("quotes a workflow name the shell would split in that query", () => {
		setRuns([
			buildCiRun({
				databaseId: 200,
				headSha: back(0),
				conclusion: "failure",
				workflowName: "Nightly CI",
			}),
		]);

		expect(check(["--notify"]).stdout).toContain("--workflow 'Nightly CI' ");
	});

	it.each([
		["absent", undefined],
		["empty", ""],
	])(
		"reports a culprit whose workflow name is %s without naming one (#3976)",
		(_, workflowName) => {
			setRuns([
				buildCiRun({
					databaseId: 200,
					headSha: back(0),
					conclusion: "failure",
					workflowName,
				}),
			]);

			const r = check(["--notify"]);
			expect(r.status).toBe(0);
			expect(r.stdout).not.toContain("undefined");
			expect(r.stdout).not.toContain("--workflow");
			expect(r.stdout).toContain("  unnamed workflow: failure\n");
			expect(r.stdout).toContain(
				"No green run of this unnamed workflow inside the last 50",
			);
			expect(r.stdout).toContain("--status success --limit 1 --json headSha");
		},
	);

	it("calls a nameless run unnamed in its finding and its verdict line (#3976)", () => {
		setRuns([
			buildCiRun({
				databaseId: 200,
				headSha: back(0),
				conclusion: "failure",
				workflowName: "",
			}),
		]);
		const red = check(["--json"]);
		expect(red.status).toBe(1);
		expect(red.stdout).toContain(
			"unnamed workflow: failure — https://example.invalid/1",
		);

		setRuns([
			buildCiRun({ databaseId: 200, headSha: back(0), workflowName: "" }),
		]);
		const green = check([]);
		expect(green.status).toBe(0);
		expect(green.stderr).toContain(": unnamed workflow success");
	});

	it("reports a range it cannot read rather than claiming there is none", () => {
		setRuns([
			buildCiRun({
				databaseId: 300,
				headSha: back(0),
				conclusion: "failure",
				createdAt: "2026-08-04T13:00:00Z",
			}),
			buildCiRun({
				databaseId: 200,
				headSha: OTHER,
				conclusion: "success",
				createdAt: "2026-08-04T12:00:00Z",
			}),
		]);

		const out = check(["--notify"]).stdout;
		expect(out).toContain("Commit range unavailable");
		expect(out).toContain("git fetch origin");
	});

	it("does not print a range at all when the only fault is an unverified run", () => {
		setRuns([buildCiRun({ databaseId: 200, conclusion: "cancelled" })]);

		const out = check(["--notify"]).stdout;
		expect(out).toContain("CI never finished");
		expect(out).not.toContain("since the last green run");
		expect(out).not.toContain("gh workflow run bisect.yml");
	});
});

describe("where your own tree sits relative to the run (mantahostels#945)", () => {
	it("counts the commits of yours the run never tested", () => {
		setRuns([
			buildCiRun({ databaseId: 200, headSha: back(2), conclusion: "failure" }),
		]);

		expect(check(["--notify"]).stdout).toContain(
			"2 commit(s) after this run, which it never tested",
		);
	});
});

describe("the bisect is offered only where it could tell you something (mantahostels#945)", () => {
	const redOver = (good: string, bad: string) =>
		setRuns([
			buildCiRun({
				databaseId: 300,
				headSha: bad,
				conclusion: "failure",
				createdAt: "2026-08-04T13:00:00Z",
			}),
			buildCiRun({
				databaseId: 200,
				headSha: good,
				conclusion: "success",
				createdAt: "2026-08-04T12:00:00Z",
			}),
		]);

	it("does not offer one for a single commit, which the range already names", () => {
		redOver(back(1), back(0));

		const out = check(["--notify"]).stdout;
		expect(out).toContain("1 commit(s) since the last green run");
		expect(out).not.toContain("gh workflow run bisect.yml");
	});

	it("offers one, plainly, for a range short enough to still read", () => {
		redOver(back(4), back(0));

		const out = check(["--notify"]).stdout;
		expect(out).toContain("Name the commit by bisect:");
		expect(out).not.toContain("Too many to read?");
	});

	it("leads with 'too many to read' once the range is long", () => {
		redOver(back(12), back(0));

		const out = check(["--notify"]).stdout;
		expect(out).toContain("Too many to read? Name the commit:");
		expect(out).toContain("gh workflow run bisect.yml");
	});

	it("still offers one when the range itself could not be read", () => {
		redOver(OTHER, back(0));

		const out = check(["--notify"]).stdout;
		expect(out).toContain("Commit range unavailable");
		expect(out).toContain("gh workflow run bisect.yml");
	});

	describe("where the tree has no bisect workflow (#6002)", () => {
		const noBisectRepo = fs.mkdtempSync(
			path.join(os.tmpdir(), "ci-status-nobisect-"),
		);
		execFileSync("git", ["clone", "-q", RANGE_REPO, noBisectRepo]);
		fs.rmSync(path.join(noBisectRepo, ".github", "workflows", "bisect.yml"));
		afterAll(() => fs.rmSync(noBisectRepo, { recursive: true, force: true }));
		const checkNoBisect = () =>
			check(["--notify"], { WFC_REPO_DIR: noBisectRepo });

		it("says none is installed, against 'offers one, plainly, for a range short enough to still read'", () => {
			redOver(back(4), back(0));

			const r = checkNoBisect();
			expect(r.status).toBe(0);
			expect(r.stdout).toContain("4 commit(s) since the last green run");
			expect(r.stdout).toContain(
				"No bisect: no .github/workflows/bisect.yml in this tree, so read the range above",
			);
			expect(r.stdout).not.toContain("gh workflow run bisect.yml");
		});

		it("points at no range where the range could not be read, against 'still offers one when the range itself could not be read'", () => {
			redOver(OTHER, back(0));

			const r = checkNoBisect();
			expect(r.status).toBe(0);
			expect(r.stdout).toContain("Commit range unavailable");
			expect(r.stdout).toContain(
				"No bisect: no .github/workflows/bisect.yml in this tree.",
			);
			expect(r.stdout).not.toContain("gh workflow run bisect.yml");
		});
	});
});

describe("a workflow that does not verify the tree cannot key the report (mantahostels#945)", () => {
	it("does not let a newer bisect run report green over a red sweep", () => {
		setRuns([
			buildCiRun({
				databaseId: 400,
				headSha: back(0),
				workflowName: "bisect",
				conclusion: "success",
				createdAt: "2026-08-04T15:00:00Z",
			}),
			buildCiRun({
				databaseId: 300,
				headSha: back(2),
				workflowName: "scheduled-checks",
				conclusion: "failure",
				createdAt: "2026-08-04T13:00:00Z",
			}),
		]);

		const out = check(["--notify"]).stdout;
		expect(out).toContain("CI is red");
		expect(out).toContain("scheduled-checks: failure");
	});

	it("passes over Dependency Graph, which GitHub runs on its own", () => {
		setRuns([
			buildCiRun({
				databaseId: 400,
				headSha: back(0),
				workflowName: "Dependency Graph",
				conclusion: "success",
				createdAt: "2026-08-04T15:00:00Z",
			}),
			buildCiRun({
				databaseId: 300,
				headSha: back(2),
				workflowName: "scheduled-checks",
				conclusion: "failure",
				createdAt: "2026-08-04T13:00:00Z",
			}),
		]);

		expect(check(["--notify"]).stdout).toContain("CI is red");
	});

	it("does not aim a bisect at a red issue-card-drift, which never ran the suite", () => {
		setRuns([
			buildCiRun({
				databaseId: 400,
				headSha: back(0),
				workflowName: "issue-card-drift",
				conclusion: "failure",
				createdAt: "2026-08-04T15:00:00Z",
			}),
			buildCiRun({
				databaseId: 300,
				headSha: back(2),
				workflowName: "scheduled-checks",
				conclusion: "success",
				createdAt: "2026-08-04T13:00:00Z",
			}),
		]);

		const r = check(["--notify"]);
		expect(r.stdout.trim()).toBe("");
		expect(r.status).toBe(0);
	});

	it.each([
		"Named rerun",
		"workflow-core named rerun",
		"Landing quiet 14h",
		"Queue ref waiting 2h",
	])(
		"reports green off CI over a newer red %s at main's sha (#4676)",
		(workflowName) => {
			setRuns([
				buildCiRun({
					databaseId: 400,
					headSha: back(0),
					workflowName,
					conclusion: "failure",
					createdAt: "2026-08-04T15:00:00Z",
				}),
				buildCiRun({
					databaseId: 300,
					headSha: back(0),
					workflowName: "CI",
					conclusion: "success",
					createdAt: "2026-08-04T13:00:00Z",
				}),
			]);
			stubRunsAndJobs([
				{
					name: "Named files",
					conclusion: "failure",
					steps: [{ name: "Run the named files", conclusion: "failure" }],
				},
			]);

			const r = check(["--notify"]);
			expect(r.stdout.trim()).toBe("");
			expect(r.status).toBe(0);
		},
	);

	it.each(["Named rerun", "workflow-core named rerun"])(
		"lists only CI's failure when a red %s shares its sha (#4676)",
		(workflowName) => {
			setRuns([
				buildCiRun({
					databaseId: 400,
					headSha: back(0),
					workflowName,
					conclusion: "failure",
					createdAt: "2026-08-04T15:00:00Z",
				}),
				buildCiRun({
					databaseId: 300,
					headSha: back(0),
					workflowName: "CI",
					conclusion: "failure",
					createdAt: "2026-08-04T13:00:00Z",
				}),
			]);

			const out = check(["--notify"]).stdout;
			expect(out).toContain("CI: failure");
			expect(out).not.toContain(workflowName);
		},
	);

	it("reports a workflow it has never heard of, rather than ignoring it", () => {
		setRuns([
			buildCiRun({
				databaseId: 400,
				headSha: back(0),
				workflowName: "some-new-workflow",
				conclusion: "failure",
			}),
		]);

		expect(check(["--notify"]).stdout).toContain("some-new-workflow: failure");
	});

	it.each(["bisect", "Named rerun", "workflow-core named rerun"])(
		"SKIPs, neither red nor green, where every run is a %s, unlike a workflow it has never heard of (#8746)",
		(workflowName) => {
			setRuns([
				buildCiRun({
					databaseId: 400,
					headSha: back(0),
					workflowName,
					conclusion: "failure",
				}),
			]);

			const r = check([]);
			expect(r.stderr).toContain("no finished CI verdict on main");
			expect(r.stderr).toContain("SKIP");
			expect(r.stderr).not.toMatch(/CI is (red|green)/);
			expect(r.status).toBe(0);
			expect(check(["--notify"]).stdout.trim()).toBe("");
		},
	);
});

it("still reports a liveness fault where every verdict was superseded (#8746)", () => {
	setWorkflows([
		{
			name: "CI",
			path: ".github/workflows/ci.yml",
			state: "disabled_manually",
		},
	]);
	setRuns([
		buildCiRun({
			databaseId: 202,
			status: "in_progress",
			conclusion: null,
			createdAt: "2026-08-04T14:00:00Z",
		}),
		buildCiRun({
			databaseId: 201,
			conclusion: "cancelled",
			createdAt: "2026-08-04T13:00:00Z",
		}),
	]);

	const r = check([]);
	expect(r.stderr).toContain("ci.yml is disabled_manually");
	expect(r.status).toBe(1);
});

describe("the trigger is named alongside the verdict (mantahostels#945)", () => {
	it("marks a scheduled sweep as one, so the range is read as covering it", () => {
		setRuns([
			buildCiRun({ databaseId: 200, conclusion: "failure", event: "schedule" }),
		]);

		expect(check(["--notify"]).stdout).toContain("CI: failure (schedule)");
	});

	it("says nothing extra when gh reported no event", () => {
		setRuns([buildCiRun({ databaseId: 200, conclusion: "failure" })]);

		expect(check(["--notify"]).stdout).toContain("CI: failure\n");
	});
});
