// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	ACTIVE,
	AUTOFIRE_MARKER,
	back,
	bare,
	buildAt,
	buildCiRun,
	buildSweepAt,
	check,
	jobsFile,
	runsFile,
	SCRIPT,
	SWEEP_NOW,
	sb,
	setRuns,
	setSweeps,
	setWorkflows,
	sweepsFile,
	workflowsFile,
} from "./lib/check-ci-status-testkit.ts";
import { stubGhScript } from "./lib/gh-stub.ts";
import { shellQuote } from "./lib/sh-quote.mts";

describe("a stale verdict fires its own sweep (mantahostels#1816)", () => {
	beforeEach(() => {
		setRuns([buildCiRun({ databaseId: 200, headSha: back(3) })]);
		setWorkflows(ACTIVE);
	});

	it("fires one when the newest sweep is older than the schedule allows", () => {
		setSweeps([buildSweepAt("03:00"), buildSweepAt("09:00")]);

		expect(check(["--notify"], buildAt(SWEEP_NOW)).stdout).toContain(
			"Fired one automatically",
		);
	});

	it("fires nothing without --write, and says --write fires it (#4449)", () => {
		setSweeps([buildSweepAt("03:00"), buildSweepAt("09:00")]);

		const out = bare(["--notify"], buildAt(SWEEP_NOW)).stdout;
		expect(out).toContain("Not firing one: `--write` fires it.");
		expect(out).not.toContain("Fired one automatically");
		expect(fs.existsSync(AUTOFIRE_MARKER)).toBe(false);
	});

	it("says nothing at 7h59m, just inside the 8h threshold", () => {
		setSweeps([buildSweepAt("03:00"), buildSweepAt("13:31")]);

		expect(check(["--notify"], buildAt(SWEEP_NOW)).stdout).not.toContain(
			"Fired one automatically",
		);
	});

	it("fires at 8h01m, just past the 8h threshold", () => {
		setSweeps([buildSweepAt("03:00"), buildSweepAt("13:29")]);

		expect(check(["--notify"], buildAt(SWEEP_NOW)).stdout).toContain(
			"Fired one automatically",
		);
	});

	it("says nothing while the newest sweep is inside the window", () => {
		setSweeps([
			buildSweepAt("03:00"),
			buildSweepAt("09:00"),
			buildSweepAt("15:00"),
			buildSweepAt("21:00"),
		]);

		expect(check(["--notify"], buildAt(SWEEP_NOW)).stdout).not.toContain(
			"Fired one automatically",
		);
	});

	it("withholds it when the newest sweep already covered HEAD", () => {
		setSweeps([
			buildSweepAt("03:00"),
			buildSweepAt("09:00", { headSha: back(0) }),
		]);

		expect(check(["--notify"], buildAt(SWEEP_NOW)).stdout).not.toContain(
			"Fired one automatically",
		);
	});

	it("fires once, then holds the cooldown for the second session start", () => {
		setSweeps([buildSweepAt("03:00"), buildSweepAt("09:00")]);

		const first = check(["--notify"], buildAt(SWEEP_NOW)).stdout;
		const second = check(["--notify"], buildAt(SWEEP_NOW)).stdout;
		expect(first).toContain("Fired one automatically");
		expect(second).not.toContain("Fired one automatically");
		expect(second).toContain("Scheduled sweeps missing");
	});

	it("holds the cooldown short of 2 minutes", () => {
		setSweeps([buildSweepAt("03:00"), buildSweepAt("09:00")]);

		check(["--notify"], buildAt(SWEEP_NOW));
		const stillCooling = check(
			["--notify"],
			buildAt("2026-08-21T21:31:59Z"),
		).stdout;
		expect(stillCooling).not.toContain("Fired one automatically");
	});

	it("fires again once the 2-minute cooldown has run out", () => {
		setSweeps([buildSweepAt("03:00"), buildSweepAt("09:00")]);

		check(["--notify"], buildAt(SWEEP_NOW));
		const later = check(["--notify"], buildAt("2026-08-21T21:32:01Z")).stdout;
		expect(later).toContain("Fired one automatically");
	});

	it("fires nothing under --recheck, and still says the verdict is stale (#856)", () => {
		setSweeps([buildSweepAt("03:00"), buildSweepAt("09:00")]);

		const out = check(["--notify", "--recheck"], buildAt(SWEEP_NOW)).stdout;
		expect(out).not.toContain("Fired one automatically");
		expect(out).toContain("Newest sweep is");
		expect(fs.existsSync(AUTOFIRE_MARKER)).toBe(false);
	});

	it("fires nothing on the on-demand form, and offers nothing either", () => {
		setSweeps([buildSweepAt("03:00"), buildSweepAt("09:00")]);

		const r = check([], buildAt(SWEEP_NOW));
		const out = r.stdout + r.stderr;
		expect(out).not.toContain("Fired one automatically");
		expect(out).not.toContain("gh workflow run scheduled-checks.yml");
		expect(out).toContain("Nothing has tested HEAD");
	});

	it("fires on a schedule with no missed slot at all, the overnight case", () => {
		setSweeps([
			buildSweepAt("21:00", { createdAt: "2026-08-20T21:00:00Z" }),
			buildSweepAt("03:00"),
			buildSweepAt("09:00"),
		]);

		const out = check(["--notify"], buildAt("2026-08-21T19:00:00Z")).stdout;
		expect(out).not.toContain("Scheduled sweeps missing");
		expect(out).toContain("Newest sweep is 10h 0m old");
		expect(out).toContain("Fired one automatically");
	});

	it("reports the staleness even when the cooldown withholds the firing", () => {
		setSweeps([buildSweepAt("03:00"), buildSweepAt("09:00")]);

		check(["--notify"], buildAt(SWEEP_NOW));
		const second = check(["--notify"], buildAt(SWEEP_NOW)).stdout;
		expect(second).toContain("Newest sweep is 12h 30m old");
		expect(second).not.toContain("Fired one automatically");
	});

	it("stops at the daily cap, however many sessions start", () => {
		setSweeps([buildSweepAt("03:00"), buildSweepAt("09:00")]);
		const clocks = [
			"2026-08-21T21:30:00Z",
			"2026-08-21T21:51:00Z",
			"2026-08-21T22:12:00Z",
		];
		for (const c of clocks)
			expect(check(["--notify"], buildAt(c)).stdout).toContain(
				"Fired one automatically",
			);

		const overCap = check(["--notify"], buildAt("2026-08-21T22:33:00Z")).stdout;
		expect(overCap).toContain("3 sweeps already fired today");
		expect(overCap).not.toContain("Fired one automatically");
	});

	it("does not wedge on a marker dated in the future", () => {
		setSweeps([buildSweepAt("03:00"), buildSweepAt("09:00")]);
		fs.writeFileSync(
			AUTOFIRE_MARKER,
			JSON.stringify({ last: Date.parse("2027-01-01T00:00:00Z"), count: 1 }),
		);

		expect(check(["--notify"], buildAt(SWEEP_NOW)).stdout).toContain(
			"Fired one automatically",
		);
	});

	it("fires nothing when the cooldown cannot be read, and says which", () => {
		setSweeps([buildSweepAt("03:00"), buildSweepAt("09:00")]);
		fs.mkdirSync(AUTOFIRE_MARKER);

		const out = check(["--notify"], buildAt(SWEEP_NOW)).stdout;
		expect(out).toContain("Could not read the sweep autofire cooldown");
		expect(out).not.toContain("Fired one automatically");
		fs.rmSync(AUTOFIRE_MARKER, { recursive: true, force: true });
	});

	it("says so when GitHub refuses the dispatch, rather than dying", () => {
		setSweeps([buildSweepAt("03:00"), buildSweepAt("09:00")]);
		vi.stubEnv(
			"WFC_GH",
			stubGhScript(
				sb.dir,
				"#!/bin/sh\n" +
					'case "$*" in\n' +
					"  *'workflow run'*) echo 'HTTP 403' >&2; exit 1 ;;\n" +
					"esac\n" +
					'for a in "$@"; do\n' +
					`  [ "$a" = "workflow" ] && exec cat ${shellQuote(workflowsFile)}\n` +
					`  [ "$a" = "--workflow" ] && exec cat ${shellQuote(sweepsFile)}\n` +
					"done\n" +
					`exec cat ${shellQuote(runsFile)}\n`,
			).gh,
		);

		const r = check(["--notify"], buildAt(SWEEP_NOW));
		expect(r.stdout).toContain("Could not fire one automatically");
		expect(r.status).toBe(0);
	});
});

describe("aggregate gh() latency under --notify is budgeted (mantahostels#2177)", () => {
	it("skips a later gh() call once the budget is spent, rather than firing it on a near-zero timeout", () => {
		setRuns([buildCiRun({ databaseId: 200, headSha: back(3) })]);
		setWorkflows(ACTIVE);
		setSweeps([buildSweepAt("03:00"), buildSweepAt("09:00")]);
		vi.stubEnv(
			"WFC_GH",
			stubGhScript(
				sb.dir,
				"#!/bin/sh\n" +
					'for a in "$@"; do\n' +
					`  [ "$a" = "view" ] && exec cat ${shellQuote(jobsFile)}\n` +
					`  [ "$a" = "workflow" ] && exec cat ${shellQuote(workflowsFile)}\n` +
					`  [ "$a" = "--workflow" ] && exec cat ${shellQuote(sweepsFile)}\n` +
					"done\n" +
					"sleep 0.5\n" +
					`exec cat ${shellQuote(runsFile)}\n`,
			).gh,
		);

		const r = check(["--notify"], {
			...buildAt(SWEEP_NOW),
			WFC_NOTIFY_BUDGET_MS: "1300",
		});
		expect(r.status).toBe(0);
		expect(r.stdout).not.toContain("Newest sweep is");
		expect(r.stdout).not.toContain("Fired one automatically");
	});

	it("leaves the on-demand form unbudgeted, which no hook times out", () => {
		setRuns([buildCiRun({ databaseId: 200, headSha: back(3) })]);
		setWorkflows(ACTIVE);
		setSweeps([buildSweepAt("03:00"), buildSweepAt("09:00")]);
		vi.stubEnv(
			"WFC_GH",
			stubGhScript(
				sb.dir,
				"#!/bin/sh\n" +
					'for a in "$@"; do\n' +
					`  [ "$a" = "view" ] && exec cat ${shellQuote(jobsFile)}\n` +
					`  [ "$a" = "workflow" ] && exec cat ${shellQuote(workflowsFile)}\n` +
					`  [ "$a" = "--workflow" ] && exec cat ${shellQuote(sweepsFile)}\n` +
					"done\n" +
					"sleep 0.5\n" +
					`exec cat ${shellQuote(runsFile)}\n`,
			).gh,
		);

		const r = check([], {
			...buildAt(SWEEP_NOW),
			WFC_NOTIFY_BUDGET_MS: "1300",
		});
		expect(r.stdout + r.stderr).toContain("Scheduled sweeps missing");
	});

	it("holds NOTIFY_BUDGET_MS under the SessionStart hook's own timeout", () => {
		const registration = JSON.parse(
			fs.readFileSync(
				path.join(__dirname, "..", "self-plugin", "hooks", "hooks.json"),
				"utf8",
			),
		);
		let hookTimeoutS: number | null = null;
		for (const matcherGroup of registration.hooks?.SessionStart ?? [])
			for (const hook of matcherGroup.hooks ?? [])
				if (
					typeof hook.command === "string" &&
					hook.command.includes("check-ci-status.js")
				)
					hookTimeoutS = hook.timeout;
		expect(
			hookTimeoutS,
			"no check-ci-status.js SessionStart hook in self-plugin/hooks/hooks.json",
		).not.toBeNull();

		const declared =
			/const NOTIFY_BUDGET_MS = envNumber\(\s*"WFC_NOTIFY_BUDGET_MS",\s*(\d[\d_]*)/.exec(
				fs.readFileSync(SCRIPT, "utf8"),
			);
		expect(
			declared,
			"no NOTIFY_BUDGET_MS in check-ci-status.js",
		).not.toBeNull();

		expect(
			Number((declared as RegExpExecArray)[1].replaceAll("_", "")),
		).toBeLessThan((hookTimeoutS as number) * 1000);
	});
});
