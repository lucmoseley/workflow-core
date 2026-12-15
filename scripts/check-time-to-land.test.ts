// @vitest-environment node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { coreFile } from "./lib/core-path-testkit.ts";
import { defineTemplate } from "./lib/git-fixture.ts";
import { runInProcess } from "./lib/run-in-process.js";

const CHECK = path.resolve(__dirname, "check-time-to-land.js");
const REPORT = path.resolve(__dirname, "time-to-land.js");
const S = 1000;

let work: string;

const mainRepo = defineTemplate((at) => {
	execFileSync("git", ["init", "-q", "-b", "main", at]);
});

beforeEach(() => {
	work = mainRepo.instantiate(
		fs.mkdtempSync(path.join(os.tmpdir(), "time-to-land-check-")),
	);
});

afterEach(() => fs.rmSync(work, { recursive: true, force: true }));

const writeLogs = (slow: number, over = 16) => {
	const now = Date.now();
	const iso = (t: number) => new Date(t).toISOString();
	const dir = path.join(work, ".claude", "tmp", "markers");
	fs.mkdirSync(dir, { recursive: true });
	const rows = Array.from({ length: 100 }, (_, k) => {
		const ref = `refs/heads/queue/r${k}`;
		const sha = String(k).padStart(40, "0");
		const at = now - 3600 * S + k * S;
		const took = (k < over ? slow : 200) * S;
		return [
			{ at: iso(at - took), event: "take", ref, sha },
			{ at: iso(at), event: "land", ref, sha },
		];
	})
		.flat()
		.sort((a, b) => a.at.localeCompare(b.at));
	fs.writeFileSync(
		path.join(dir, ".queue-log.jsonl"),
		`${rows.map((r) => JSON.stringify(r)).join("\n")}\n`,
	);
	fs.writeFileSync(
		path.join(dir, ".lander.log"),
		[
			`${iso(now - 1000 * S)} take-batch onto m0 as lander/batch-0: queue/r0@000000000`,
			`${iso(now - 999 * S)} merge-members onto m0: queue/r0`,
			`${iso(now - 990 * S)} test-sha abc`,
			`${iso(now - 810 * S)} fast-forward-main abc`,
			"",
		].join("\n"),
	);
	return now;
};

const run = (script: string, args: string[]) => {
	const env: NodeJS.ProcessEnv = {
		...process.env,
		WFC_MODULES: "",
		CLAUDE_PROJECT_DIR: work,
	};
	delete env.WFC_NOTIFY_PERSIST;
	return runInProcess(script, args, { cwd: work, env });
};

it("warns where enough of the week's stays are over 3 times the green suite's p50, naming both and the report", () => {
	writeLogs(541);

	const r = run(CHECK, ["--notify"]);

	expect(r.status, r.stderr).toBe(0);
	expect(r.stdout).toContain(
		"SLOW-LANDING — take-to-land p90 541 s, p50 200 s, over 100 queue ref(s) taken and landed or dropped in 7 days; target 540 s, 3 times the green suite's p50 of 180 s over 1 run(s); 16 of 100 over the target, 16 calling it over",
	);
	expect(r.stdout).toContain(`node ${coreFile("scripts/time-to-land.js")}`);
});

it("warns of nothing one stay short of the count, however slow the stays over", () => {
	writeLogs(5000, 15);

	const r = run(CHECK, ["--json"]);

	expect(r.status, r.stderr).toBe(0);
	expect(JSON.parse(r.stdout)).toMatchObject({
		overTarget: 15,
		overNeeded: 16,
		over: false,
	});
});

it("warns of nothing at the target", () => {
	writeLogs(540);
	const at = run(CHECK, ["--notify"]);

	expect(at.status, at.stderr).toBe(0);
	expect(at.stdout).not.toContain("SLOW-LANDING");
});

it("reads only the stays begun and ended in the window it is given, counting those over the target, and refuses a time that is none", () => {
	writeLogs(5000);
	const now = Date.now();
	const iso = (t: number) => new Date(t).toISOString();
	const early = run(CHECK, [
		"--since",
		iso(now - 8700 * S),
		"--until",
		iso(now - 3600 * S + 50.5 * S),
		"--json",
	]);
	const late = run(CHECK, ["--since", iso(now - 3800 * S + 5.5 * S), "--json"]);
	const zoneless = run(CHECK, ["--since", "2026-11-10T16:13:04"]);
	const future = run(CHECK, ["--since", iso(now + 3600 * S)]);

	expect(early.status, early.stderr).toBe(0);
	const e = JSON.parse(early.stdout);
	expect([e.stays, e.overTarget]).toEqual([51, null]);
	expect(e.summary).toMatch(/unjudged: no green run .* 51 queue ref/);
	expect(JSON.parse(late.stdout)).toMatchObject({ stays: 84, overTarget: 0 });
	expect([zoneless.status, future.status]).toEqual([2, 2]);
	expect(zoneless.stdout + zoneless.stderr).toContain(
		"--since takes an RFC 3339 time with its offset",
	);
	expect(future.stdout + future.stderr).toContain("--since must fall before");
});

it("reports the window's batches and queue refs against the target, and refuses a time that is none", () => {
	writeLogs(541);

	const r = run(REPORT, []);
	const bad = run(REPORT, ["--since", "yesterday"]);

	expect(r.status, r.stderr).toBe(0);
	expect(r.stdout).toContain("batches taken 1: green 1, red path 0");
	expect(r.stdout).toMatch(
		/first take -> land or drop\s+n= 100\s+p50=\s+200\s+p90=\s+541/,
	);
	expect(r.stdout).toContain(
		"target: p90 first take -> land or drop at or under 3 x the green suite's p50 = 540 s",
	);
	expect(bad.status).toBe(2);
});

it("accepts a bare date and <N>d as the window's start in the check and the report", () => {
	writeLogs(541);
	const date = new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10);

	for (const since of ["1d", date]) {
		const check = run(CHECK, ["--since", since, "--json"]);
		expect(check.status, check.stderr).toBe(0);
		expect(JSON.parse(check.stdout)).toMatchObject({ stays: 100 });
		const report = run(REPORT, ["--since", since]);
		expect(report.status, report.stderr).toBe(0);
		expect(report.stdout).toMatch(/first take -> land or drop\s+n= 100/);
	}
});

it("names each log whose oldest retained row falls after the window opens, with the gap and the --since that reads it whole, in the check and the report, and stays quiet over a window the logs cover", () => {
	const now = writeLogs(541);
	const iso = (t: number) => new Date(t).toISOString();
	const since = iso(now - 7200 * S);
	const queueOldest = now - 3600 * S - 541 * S;
	const landerOldest = now - 1000 * S;

	const report = run(REPORT, ["--since", since]);
	const check = run(CHECK, ["--since", since, "--json"]);
	const coveredSince = iso(now - 900 * S);
	const covered = run(REPORT, ["--since", coveredSince]);
	const coveredCheck = run(CHECK, ["--since", coveredSince, "--json"]);

	expect(report.status, report.stderr).toBe(0);
	expect(check.status, check.stderr).toBe(0);
	expect(report.stdout.split("\n")[0]).toContain("PARTIAL-WINDOW");
	for (const [log, oldest, gap] of [
		[".queue-log.jsonl", queueOldest, "51 min"],
		[".lander.log", landerOldest, "2 h"],
	] as const) {
		const warning = `PARTIAL-WINDOW — ${log} holds nothing before ${iso(oldest)}, its oldest retained row; the window opens ${since}, so its figures miss the ${gap} between. A full reading needs --since at or after ${iso(oldest)}`;
		expect(report.stdout).toContain(warning);
		expect(JSON.parse(check.stdout).partial).toContain(warning);
	}
	expect(covered.status, covered.stderr).toBe(0);
	expect(covered.stdout + covered.stderr).not.toContain("PARTIAL-WINDOW");
	expect(coveredCheck.status, coveredCheck.stderr).toBe(0);
	expect(JSON.parse(coveredCheck.stdout).partial).toEqual([]);
});
