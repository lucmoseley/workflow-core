// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	BEHIND_REPO,
	back,
	buildAt,
	buildCiRun,
	check,
	HATCH_TIME,
	OTHER,
	SCRIPT,
	SWEEP_SOON,
	sb,
	setRuns,
} from "./lib/check-ci-status-testkit.ts";
import { runInProcess } from "./lib/run-in-process.js";

describe("the green path says what the last sweep actually covered (mantahostels#976)", () => {
	it("names the run, its trigger and its age instead of a bare sha", () => {
		setRuns([
			buildCiRun({
				databaseId: 200,
				headSha: back(3),
				event: "schedule",
				createdAt: "2026-08-20T11:00:00Z",
			}),
		]);

		const r = check([], buildAt("2026-08-20T14:12:00Z"));
		expect(r.stderr).toContain("CI success (schedule)");
		expect(r.stderr).toContain("3h 12m ago");
		expect(r.status).toBe(0);
	});

	it("states how many commits the run never tested", () => {
		setRuns([buildCiRun({ databaseId: 200, headSha: back(5) })]);

		const out = check([], buildAt(HATCH_TIME)).stderr;
		expect(out).toContain("5 commit(s) after this run, which it never tested");
		expect(out).toContain("5 commit(s) behind your HEAD");
	});

	it("says nothing about coverage when the run tested HEAD itself", () => {
		setRuns([buildCiRun({ databaseId: 200, headSha: back(0) })]);

		const r = check([], buildAt(HATCH_TIME));
		expect(r.stderr).not.toContain("Your HEAD is");
		expect(r.stderr).toContain("CI is green");
	});

	it("stays silent at session start even when HEAD is uncovered (mantahostels#949 decision 2)", () => {
		setRuns([buildCiRun({ databaseId: 200, headSha: back(3) })]);

		const r = check(["--notify"], buildAt(HATCH_TIME));
		expect(r.stdout.trim()).toBe("");
		expect(r.status).toBe(0);
	});
});

describe("how long HEAD stays untested is reported, never offered (mantahostels#976, mantahostels#2203)", () => {
	it("says how far off the next sweep is, and offers no command for it", () => {
		setRuns([buildCiRun({ databaseId: 200, headSha: back(3) })]);

		const out = check([], buildAt(HATCH_TIME)).stderr;
		expect(out).toContain("Nothing has tested HEAD");
		expect(out).toContain("15:00 UTC");
		expect(out).not.toContain("gh workflow run scheduled-checks.yml");
	});

	it("withholds the report when the next sweep is less than two hours away", () => {
		setRuns([buildCiRun({ databaseId: 200, headSha: back(3) })]);

		expect(check([], buildAt(SWEEP_SOON)).stderr).not.toContain(
			"Nothing has tested HEAD",
		);
	});

	it("withholds it when HEAD is already covered", () => {
		setRuns([buildCiRun({ databaseId: 200, headSha: back(0) })]);

		expect(check([], buildAt(HATCH_TIME)).stderr).not.toContain(
			"Nothing has tested HEAD",
		);
	});

	it("holds the same sweep schedule the workflow it points at does", () => {
		const workflow = fs.readFileSync(
			path.join(
				__dirname,
				"..",
				".github",
				"workflows",
				"scheduled-checks.yml",
			),
			"utf8",
		);
		const cron = /cron:\s*"0\s+([\d,]+)\s+\*\s+\*\s+\*"/.exec(workflow);
		expect(
			cron,
			'no `cron: "0 <hours> * * *"` in scheduled-checks.yml',
		).not.toBeNull();

		const declared = /const SWEEP_HOURS_UTC = \[([\d,\s]+)\];/.exec(
			fs.readFileSync(path.join(__dirname, "lib", "sweep-ledger.js"), "utf8"),
		);
		expect(
			declared,
			"no SWEEP_HOURS_UTC in lib/sweep-ledger.js",
		).not.toBeNull();

		expect((declared as RegExpExecArray)[1].split(",").map(Number)).toEqual(
			(cron as RegExpExecArray)[1].split(",").map(Number),
		);
	});
});

describe("the green report's edges (mantahostels#976)", () => {
	it("rolls over to the next day's first sweep after the last one of today", () => {
		setRuns([buildCiRun({ databaseId: 200, headSha: back(3) })]);

		const out = check([], buildAt("2026-08-20T22:00:00Z")).stderr;
		expect(out).toContain("03:00 UTC");
		expect(out).toContain("5h 0m away");
	});

	it("says the age is unreadable rather than inventing one", () => {
		setRuns([
			buildCiRun({
				databaseId: 200,
				headSha: back(0),
				createdAt: "not a date",
			}),
		]);

		const r = check([], buildAt(HATCH_TIME));
		expect(r.stderr).toContain("age unreadable");
		expect(r.stderr).toContain("undated verdict");
		expect(r.status).toBe(0);
	});

	it("gives a sweep older than a day in days and hours", () => {
		setRuns([
			buildCiRun({
				databaseId: 200,
				headSha: back(0),
				createdAt: "2026-08-17T08:30:00Z",
			}),
		]);

		expect(check([], buildAt("2026-08-20T12:30:00Z")).stderr).toContain(
			"3d 4h ago",
		);
	});

	it("tells you to fetch when the run is AHEAD of your HEAD", () => {
		setRuns([buildCiRun({ databaseId: 200, headSha: back(0) })]);

		const r = runInProcess(SCRIPT, [], {
			env: {
				...process.env,
				WFC_REPO_DIR: BEHIND_REPO,
				...buildAt(HATCH_TIME),
			},
			cwd: sb.repo,
		});
		expect(r.stderr).toContain("3 commit(s) behind this run");
		expect(r.stderr).toContain("Fetch before chasing it");
		expect(r.stderr).not.toContain("Nothing has tested HEAD");
	});

	it("withholds the untested report when it cannot tell what HEAD is", () => {
		setRuns([buildCiRun({ databaseId: 200, headSha: OTHER })]);

		const out = check([], buildAt(HATCH_TIME)).stderr;
		expect(out).toContain("which is not the sha this run tested");
		expect(out).not.toContain("Nothing has tested HEAD");
	});

	it("does not read a broken git as a covered HEAD", () => {
		const notARepo = fs.mkdtempSync(
			path.join(os.tmpdir(), "ci-status-norepo-"),
		);
		setRuns([buildCiRun({ databaseId: 200, headSha: back(3) })]);

		const r = runInProcess(SCRIPT, [], {
			env: { ...process.env, WFC_REPO_DIR: notARepo, ...buildAt(HATCH_TIME) },
			cwd: sb.repo,
		});
		expect(r.stderr).not.toContain("on your HEAD");
		expect(r.stderr).toContain(`at ${back(3).slice(0, 7)}`);
		expect(r.stderr).not.toContain("Nothing has tested HEAD");
	});

	it("refuses to run on an injected clock it cannot parse, naming WFC_NOW", () => {
		setRuns([buildCiRun({ databaseId: 200, headSha: back(3) })]);

		const r = check([], buildAt("half past tuesday"));
		expect(r.stderr).toContain("WFC_NOW is not a date");
		expect(r.status).toBe(2);
	});
});
