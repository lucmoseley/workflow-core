// @vitest-environment node
import fs from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
	back,
	buildCiRun,
	check,
	HEAD,
	OTHER,
	runsFile,
	SCRIPT,
	STUB_GH_TIMEOUT_MS,
	sb,
	setRuns,
	stubRunsAndJobs,
} from "./lib/check-ci-status-testkit.ts";
import { GH_FAILING_SCRIPT, stubGhScript } from "./lib/gh-stub.ts";
import { SWEEP_GH_TIMEOUT_MS } from "./lib/sweep-ledger.js";

describe("a red run on the branch is reported (mantahostels#143)", () => {
	it("names the failing workflow and links its run", () => {
		setRuns([
			buildCiRun({
				databaseId: 200,
				conclusion: "failure",
				url: "https://example.invalid/200",
			}),
		]);

		const r = check(["--notify"]);
		expect(r.stdout).toContain("CI is red");
		expect(r.stdout).toContain("CI: failure");
		expect(r.stdout).toContain("https://example.invalid/200");
		expect(r.status).toBe(0);
	});

	it("says nothing at all when every run on the newest sha passed", () => {
		setRuns([
			buildCiRun({ databaseId: 200, workflowName: "CI" }),
			buildCiRun({ databaseId: 201, workflowName: "document-guards" }),
		]);

		const r = check(["--notify"]);
		expect(r.stdout.trim()).toBe("");
		expect(r.status).toBe(0);
	});

	it("reports a conclusion it does not recognise, rather than passing it", () => {
		setRuns([buildCiRun({ databaseId: 200, conclusion: "some_new_verdict" })]);

		expect(check(["--notify"]).stdout).toContain("some_new_verdict");
	});

	it("reports a cancelled run nothing superseded as unverified, not as red", () => {
		setRuns([buildCiRun({ databaseId: 200, conclusion: "cancelled" })]);

		const r = check(["--notify"]);
		expect(r.stdout).toContain("CI never finished");
		expect(r.stdout).toContain("unverified");
		expect(r.stdout).not.toContain("CI is red");
	});
});

describe("a cancelled run superseded by a newer one carries no verdict", () => {
	it("says nothing when a newer run of the same workflow took over", () => {
		setRuns([
			buildCiRun({
				databaseId: 202,
				headSha: HEAD,
				status: "queued",
				conclusion: null,
				createdAt: "2026-08-04T14:00:00Z",
			}),
			buildCiRun({
				databaseId: 201,
				headSha: HEAD,
				conclusion: "cancelled",
				createdAt: "2026-08-04T13:00:00Z",
			}),
			buildCiRun({ databaseId: 200, createdAt: "2026-08-04T12:00:00Z" }),
		]);

		expect(check(["--notify"]).stdout.trim()).toBe("");
	});

	it("keyed per workflow: another workflow's newer run supersedes nothing", () => {
		setRuns([
			buildCiRun({
				databaseId: 201,
				workflowName: "document-guards",
				createdAt: "2026-08-04T13:00:00Z",
			}),
			buildCiRun({
				databaseId: 200,
				workflowName: "CI",
				conclusion: "cancelled",
				createdAt: "2026-08-04T12:00:00Z",
			}),
		]);

		expect(check(["--notify"]).stdout).toContain("CI never finished");
	});

	it("passes over a superseded sha rather than reading it as all-clear", () => {
		setRuns([
			buildCiRun({
				databaseId: 202,
				headSha: HEAD,
				status: "queued",
				conclusion: null,
				createdAt: "2026-08-04T14:00:00Z",
			}),
			buildCiRun({
				databaseId: 201,
				headSha: HEAD,
				conclusion: "cancelled",
				createdAt: "2026-08-04T13:00:00Z",
			}),
			buildCiRun({
				databaseId: 200,
				conclusion: "failure",
				createdAt: "2026-08-04T12:00:00Z",
			}),
		]);

		const r = check(["--notify"]);
		expect(r.stdout).toContain("CI is red");
		expect(r.stdout).toContain(OTHER.slice(0, 7));
	});

	it("SKIPs rather than passing when nothing in the window carries a verdict", () => {
		setRuns([
			buildCiRun({
				databaseId: 202,
				status: "queued",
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
		expect(r.stderr).toContain("SKIP");
		expect(r.stderr).toContain("outside the 50-run window");
		expect(r.stdout).not.toContain("green");
	});

	it("counts a red run and an unfinished one separately on the same sha", () => {
		setRuns([
			buildCiRun({
				databaseId: 201,
				workflowName: "CI",
				conclusion: "failure",
			}),
			buildCiRun({
				databaseId: 200,
				workflowName: "document-guards",
				conclusion: "cancelled",
			}),
		]);

		const r = check(["--notify"]);
		expect(r.stdout).toContain("1 failing run(s)");
		expect(r.stdout).toContain("1 cancelled run(s) nothing superseded");
	});
});

describe("an unverified run is labelled as one wherever it surfaces", () => {
	it("counts them under their own noun, not as failures", () => {
		setRuns([buildCiRun({ databaseId: 200, conclusion: "cancelled" })]);

		expect(check(["--notify"]).stdout).toContain(
			"unverified CI run(s) on main",
		);
	});

	it("tags the finding UNVERIFIED-RUN, so a reader can tell it from a red one", () => {
		setRuns([buildCiRun({ databaseId: 200, conclusion: "cancelled" })]);

		const out = JSON.parse(check(["--json"]).stdout);
		expect(out.findings.map((f: { tag: string }) => f.tag)).toEqual([
			"UNVERIFIED-RUN",
		]);
	});

	it("says so when suppressing a repeat, rather than calling it red", () => {
		setRuns([buildCiRun({ databaseId: 200, conclusion: "cancelled" })]);
		check(["--notify"]);

		expect(check(["--notify", "--json"]).stdout).toContain(
			"CI never finished on main, already reported",
		);
	});
});

describe("only the newest COMPLETED sha is judged (mantahostels#143)", () => {
	it("ignores a failure that a later, greener commit has superseded", () => {
		setRuns([
			buildCiRun({
				databaseId: 300,
				headSha: HEAD,
				createdAt: "2026-08-04T13:00:00Z",
			}),
			buildCiRun({
				databaseId: 200,
				conclusion: "failure",
				createdAt: "2026-08-04T12:00:00Z",
			}),
		]);

		expect(check(["--notify"]).stdout.trim()).toBe("");
	});

	it("still reports the last push's failure while the new push is queued", () => {
		setRuns([
			buildCiRun({
				databaseId: 300,
				headSha: HEAD,
				status: "queued",
				conclusion: null,
				createdAt: "2026-08-04T13:00:00Z",
			}),
			buildCiRun({
				databaseId: 200,
				conclusion: "failure",
				createdAt: "2026-08-04T12:00:00Z",
			}),
		]);

		const r = check(["--notify"]);
		expect(r.stdout).toContain("CI is red");
		expect(r.stdout).toContain(OTHER.slice(0, 7));
	});

	it("warns that the failure is not on your HEAD when it is not", () => {
		setRuns([buildCiRun({ databaseId: 200, conclusion: "failure" })]);

		expect(check(["--notify"]).stdout).toContain("Your HEAD is");
	});

	it("does not warn when the failure is on your own HEAD", () => {
		setRuns([
			buildCiRun({ databaseId: 200, headSha: back(0), conclusion: "failure" }),
		]);

		expect(check(["--notify"]).stdout).not.toContain("Your HEAD is");
	});
});

describe("a check that cannot see CI never claims all-clear (mantahostels#143)", () => {
	it("exits 0 and silently in --notify when GitHub is unreachable", () => {
		stubGhScript(sb.dir, GH_FAILING_SCRIPT);

		const r = check(["--notify"]);
		expect(r.stdout.trim()).toBe("");
		expect(r.status).toBe(0);
	});

	it("says SKIP rather than OK when GitHub is unreachable, run by hand", () => {
		stubGhScript(sb.dir, GH_FAILING_SCRIPT);

		const r = check([]);
		expect(r.stderr).toContain("SKIP");
		expect(r.stderr).not.toContain("OK:");
		expect(r.status).toBe(0);
	});

	it("says BROKEN, not SKIP, when gh fails with no reason given", () => {
		stubGhScript(sb.dir, "#!/bin/sh\nexit 1\n");

		const r = check([]);
		expect(r.stderr).toContain("BROKEN");
		expect(r.stderr).not.toContain("SKIP");
		expect(r.stdout).not.toContain("OK:");
		expect(r.status).toBe(2);
	});

	it("says SKIP, naming the timeout, when a gh call times out, as it does when GitHub is unreachable (#6208)", () => {
		stubGhScript(sb.dir, "#!/bin/sh\nexec sleep 12\n");

		const r = check([], { WFC_SWEEP_GH_TIMEOUT_MS: STUB_GH_TIMEOUT_MS });
		expect(r.stderr).toContain("SKIP");
		expect(r.stderr).toContain("did not answer within the timeout");
		expect(r.stderr).not.toContain("BROKEN");
		expect(r.stderr).not.toContain("GitHub was reachable");
		expect(r.stdout).not.toContain("OK:");
		expect(r.status).toBe(0);
	});

	it("still reports a broken check under --notify, where a skip stays quiet", () => {
		stubGhScript(sb.dir, "#!/bin/sh\nexit 1\n");

		const r = check(["--notify"]);
		expect(r.stdout).toContain("BROKEN");
		expect(r.status).toBe(0);
	});

	it("does not read unparseable gh output as a green build", () => {
		fs.writeFileSync(runsFile, "not json at all");

		const r = check([]);
		expect(r.stderr).toContain("BROKEN");
		expect(r.stdout).not.toContain("OK:");
	});

	it("says BROKEN on gh JSON that is not a list of runs", () => {
		fs.writeFileSync(runsFile, JSON.stringify([{ databaseId: "200" }]));

		const r = check([]);
		expect(r.stderr).toContain("BROKEN");
		expect(r.stderr).toContain("row 0: field databaseId is not a number");
		expect(r.stdout).not.toContain("OK:");
	});

	it("gives every gh() call site a timeout routed through ghTimeout() (mantahostels#2134, mantahostels#2177)", () => {
		const src = fs
			.readFileSync(SCRIPT, "utf8")
			.replace(/\/\*[\s\S]*?\*\//g, "")
			.replace(/(^|\s)\/\/.*$/gm, "");
		const calls = [...src.matchAll(/\bgh(?:Json)?\(/g)];
		expect(calls.length).toBeGreaterThan(0);
		for (const call of calls) {
			const window = src.slice(call.index, call.index + 300);
			expect(window).toMatch(/timeout(:\s*\w+|\s*[,}])/);
		}
	});

	it("never gives a single gh() call more than 8000ms (mantahostels#2134)", () => {
		const src = fs.readFileSync(SCRIPT, "utf8");
		const fn = /function ghTimeout\(deadline\) \{([\s\S]*?)\n\}/.exec(src);
		expect(fn, "no ghTimeout() in check-ci-status.js").not.toBeNull();
		expect((fn as RegExpExecArray)[1]).toMatch(
			/Math\.min\(\s*SWEEP_GH_TIMEOUT_MS,\s*remaining\s*\)/,
		);
		expect(SWEEP_GH_TIMEOUT_MS).toBeLessThanOrEqual(8000);
	});

	it("holds the 8000ms cap however high WFC_SWEEP_GH_TIMEOUT_MS is set (#7503)", () => {
		vi.stubEnv("WFC_SWEEP_GH_TIMEOUT_MS", "9000");
		const ledger = require.resolve("./lib/sweep-ledger.js");
		delete require.cache[ledger];
		try {
			expect(require(ledger).SWEEP_GH_TIMEOUT_MS).toBeLessThanOrEqual(8000);
		} finally {
			delete require.cache[ledger];
		}
	});
});

describe("run by hand, it is a check with an exit code (mantahostels#143)", () => {
	it("exits 1 and reports on stderr when CI is red", () => {
		setRuns([buildCiRun({ databaseId: 200, conclusion: "failure" })]);

		const r = check([]);
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("CI is red");
	});

	it("exits 0 and says so on stderr when CI is green", () => {
		setRuns([buildCiRun({ databaseId: 200 })]);

		const r = check([]);
		expect(r.status).toBe(0);
		expect(r.stderr).toContain("CI is green");
	});

	it("ignores the stamp, so a hand run always answers", () => {
		setRuns([buildCiRun({ databaseId: 200, conclusion: "failure" })]);

		check(["--notify"]);
		expect(check([]).status).toBe(1);
	});
});

describe("the verdict is read off `conclusion`, never off `status` (mantahostels#945)", () => {
	it("reports a run that has concluded while its status still says in_progress", () => {
		setRuns([
			buildCiRun({
				databaseId: 200,
				status: "in_progress",
				conclusion: "failure",
				createdAt: "2026-08-04T13:00:00Z",
			}),
			buildCiRun({ databaseId: 199, createdAt: "2026-08-04T12:00:00Z" }),
		]);

		expect(check(["--notify"]).stdout).toContain("CI is red");
	});

	it("still passes over a run that has reached no verdict at all", () => {
		setRuns([
			buildCiRun({
				databaseId: 300,
				status: "completed",
				conclusion: null,
				createdAt: "2026-08-04T13:00:00Z",
			}),
			buildCiRun({
				databaseId: 200,
				conclusion: "failure",
				createdAt: "2026-08-04T12:00:00Z",
			}),
		]);

		expect(check(["--notify"]).stdout).toContain("CI is red");
	});
});

describe("the failing step is named, not just the workflow (mantahostels#945)", () => {
	it("names the job and the step that failed", () => {
		setRuns([buildCiRun({ databaseId: 200, conclusion: "failure" })]);
		stubRunsAndJobs([
			{
				name: "Full suite / Lint and tests",
				conclusion: "failure",
				steps: [
					{ name: "Install dependencies", conclusion: "success" },
					{ name: "Biome ci", conclusion: "success" },
					{ name: "Vitest", conclusion: "failure" },
				],
			},
		]);

		expect(check(["--notify"]).stdout).toContain(
			"Full suite / Lint and tests › Vitest",
		);
	});

	it("leaves out the steps cancelled as a consequence of the failing one", () => {
		setRuns([buildCiRun({ databaseId: 200, conclusion: "failure" })]);
		stubRunsAndJobs([
			{
				name: "Document guards",
				conclusion: "failure",
				steps: [
					{ name: "Check the doc map", conclusion: "failure" },
					{ name: "Report superseded values", conclusion: "cancelled" },
				],
			},
		]);

		const out = check(["--notify"]).stdout;
		expect(out).toContain("Document guards › Check the doc map");
		expect(out).not.toContain("Report superseded values");
	});

	it("falls back to the job name when no step reached a verdict", () => {
		setRuns([buildCiRun({ databaseId: 200, conclusion: "failure" })]);
		stubRunsAndJobs([{ name: "Python", conclusion: "failure", steps: [] }]);

		expect(check(["--notify"]).stdout).toContain("    Python");
	});

	it("says so rather than dying when the step list cannot be read", () => {
		setRuns([buildCiRun({ databaseId: 200, conclusion: "failure" })]);

		const r = check(["--notify"]);
		expect(r.stdout).toContain("could not read which step failed");
		expect(r.stdout).toContain("CI is red");
		expect(r.status).toBe(0);
	});
});
