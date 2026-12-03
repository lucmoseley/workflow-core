// @vitest-environment node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { installGhStubServer } from "./gh-stub.ts";
import { defineTemplate } from "./git-fixture.ts";
import { readFiringAlarms } from "./queue-alarms.js";

const OLD = "b".repeat(40);

let tmp: string;
let work: string;
let main: string;
let log: string;
let runs: string;

const git = (cwd: string, args: string[]) =>
	execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

const buildRun = (
	hour: number,
	conclusion: string,
	headSha = main,
	{ headBranch = "main", event = "schedule" } = {},
) => ({
	databaseId: hour,
	headBranch,
	event,
	conclusion,
	createdAt: new Date(Date.UTC(2026, 10, 7, hour)).toISOString(),
	headSha,
});

const quietRuns = (rows: unknown[]) => {
	const workflows = path.join(work, ".github", "workflows");
	fs.mkdirSync(workflows, { recursive: true });
	fs.writeFileSync(path.join(workflows, "landing-quiet.yml"), "");
	fs.writeFileSync(runs, JSON.stringify({ "landing-quiet.yml": rows }));
};

const pushed = defineTemplate((dir) => {
	const remote = path.join(dir, "remote.git");
	const clone = path.join(dir, "work");
	git(dir, ["init", "-q", "--bare", "-b", "main", remote]);
	git(dir, ["clone", "-q", remote, clone]);
	git(clone, ["config", "user.email", "t@t"]);
	git(clone, ["config", "user.name", "t"]);
	git(clone, ["commit", "-q", "--allow-empty", "-m", "seed"]);
	git(clone, ["push", "-q", "origin", "HEAD:main"]);
});

const serveGh = installGhStubServer(`const fs = require("node:fs");
const path = require("node:path");
const a = argv;
fs.appendFileSync(path.join(env.GH_STUB_DIR, "calls.log"), a.join(" ") + "\\n");
if (a[0] !== "run" || a[1] !== "list") exit(1);
const all = JSON.parse(fs.readFileSync(path.join(env.GH_STUB_DIR, "runs.json"), "utf8"));
const stale = ["--branch", "--event", "--commit"].some((f) => a.includes(f));
out(JSON.stringify(stale ? [] : (all[a[a.indexOf("--workflow") + 1]] ?? [])));
`);

beforeEach(() => {
	tmp = pushed.instantiate(
		fs.mkdtempSync(path.join(os.tmpdir(), "queue-alarms-")),
	);
	work = path.join(tmp, "work");
	log = path.join(tmp, "calls.log");
	runs = path.join(tmp, "runs.json");
	main = git(work, ["rev-parse", "HEAD"]);
	vi.stubEnv("WFC_GH", serveGh(tmp).gh);
});

afterEach(() => {
	vi.unstubAllEnvs();
	fs.rmSync(tmp, { recursive: true, force: true });
});

it("reads no run, nor main, where the checkout has no alarm workflow", () => {
	expect(readFiringAlarms(work)).toEqual({ main: null, alarms: [] });
	expect(fs.existsSync(log)).toBe(false);
});

it("fires on the failed scheduled runs on main at the remote's main, newest first, counting them, off the unfiltered listing", () => {
	quietRuns([
		buildRun(11, "failure", main, { headBranch: "lander/x" }),
		buildRun(10, "success", main, { event: "workflow_dispatch" }),
		buildRun(9, "failure"),
		buildRun(8, "failure"),
		buildRun(7, "failure", OLD),
	]);

	expect(readFiringAlarms(work)).toEqual({
		main,
		alarms: [
			{
				name: "Landing quiet 14h",
				run: 9,
				at: Date.UTC(2026, 10, 7, 9),
				count: 2,
			},
		],
	});
	expect(fs.readFileSync(log, "utf8")).toMatch(
		/^run list --workflow landing-quiet\.yml --limit /,
	);
});

it("fires on none once main has moved past every failed run", () => {
	quietRuns([buildRun(9, "failure", OLD)]);

	expect(readFiringAlarms(work).alarms).toEqual([]);
});

it("fires on none where the newest run at main's sha passed, nor on a cancelled one", () => {
	quietRuns([buildRun(9, "success"), buildRun(8, "failure")]);
	expect(readFiringAlarms(work).alarms).toEqual([]);

	quietRuns([buildRun(9, "cancelled")]);
	expect(readFiringAlarms(work).alarms).toEqual([]);
});

it("reads a run row that lacks a run's fields as unreadable, never as fewer runs", () => {
	quietRuns([
		{ databaseId: 10, headBranch: "main", event: "schedule" },
		buildRun(9, "failure"),
	]);
	expect(() => readFiringAlarms(work)).toThrow(
		/row 0: field createdAt is not a string/,
	);

	quietRuns([{ ...buildRun(10, "failure"), conclusion: 1 }]);
	expect(() => readFiringAlarms(work)).toThrow(
		"Landing quiet 14h's runs: row 0: field conclusion is not a string or null",
	);

	quietRuns(["junk", buildRun(9, "failure")]);
	expect(() => readFiringAlarms(work)).toThrow(/row 0 is not an object/);
});
