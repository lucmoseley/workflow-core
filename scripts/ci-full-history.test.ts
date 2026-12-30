// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { keptSpawn } from "./lib/kept-spawn.js";
import { loadWorkflow } from "./lib/workflow-yaml-testkit.ts";

const STEPS = Object.values(
	loadWorkflow(path.resolve(__dirname, "../.github/workflows/ci.yml")).jobs,
).flatMap((job) => job.steps ?? []);

const runOf = (name: string) => {
	const run = STEPS.find((step) => step.name === name)?.run;
	if (!run) throw new Error(`no run block for step ${name}`);
	return run;
};

const { spawnSync, execFileSync } = keptSpawn("timeout");

let tmp: string;

beforeEach(() => {
	tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ci-full-history-"));
	fs.mkdirSync(path.join(tmp, ".git"));
});

afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

const fetchHistory = (hangsWhen: string, beforeHang = ":") => {
	const git = path.join(tmp, "git");
	fs.writeFileSync(
		git,
		`#!/bin/sh
if [ "$1" = rev-parse ]; then
	if [ -e complete ]; then echo false; else echo true; fi
	exit 0
fi
echo x >> calls
[ -e .git/shallow.lock ] && exit 128
if ${hangsWhen}; then : > .git/shallow.lock; ${beforeHang}; exec sleep 30; fi
`,
	);
	fs.chmodSync(git, 0o755);
	const script = `${runOf("Start full history")}\n${runOf("Full history")}`;
	const r = spawnSync("bash", ["-e", "-c", script], {
		cwd: tmp,
		encoding: "utf8",
		env: {
			PATH: `${tmp}:${process.env.PATH}`,
			RUNNER_TEMP: tmp,
			GITHUB_SHA: "abc",
			HISTORY_ATTEMPT_S: "1",
		},
	});
	const calls = fs.readFileSync(path.join(tmp, "calls"), "utf8");
	return {
		status: r.status,
		stdout: r.stdout,
		calls: calls.trim().split("\n").length,
	};
};

it("takes one attempt for a healthy fetch", () => {
	const r = fetchHistory("false");
	expect(r.status).toBe(0);
	expect(r.calls).toBe(1);
});

it("ends a stalled fetch, clears its lock and passes on the next attempt (#8680)", () => {
	const r = fetchHistory('[ "$(wc -l < calls)" -eq 1 ]');
	expect(r.status).toBe(0);
	expect(r.calls).toBe(2);
	expect(r.stdout).toContain("attempt 1 of 2 ended 124");
	expect(r.stdout).toContain("attempt 2 of 2 ended 0");
});

it("passes where the killed attempt had already completed the history (#8680)", () => {
	const r = fetchHistory("true", ": > complete");
	expect(r.status).toBe(0);
	expect(r.calls).toBe(1);
});

it("fails where every attempt stalls, naming each (#8680)", () => {
	const r = fetchHistory("true");
	expect(r.status).not.toBe(0);
	expect(r.stdout).toContain("attempt 1 of 2 ended 124");
	expect(r.stdout).toContain("attempt 2 of 2 ended 124");
});

it("is refused by real git while a shallow.lock stands, as the stand-in is", () => {
	const git = (cwd: string, ...args: string[]) =>
		execFileSync("git", args, { cwd, stdio: "pipe" });
	const origin = path.join(tmp, "origin");
	const clone = path.join(tmp, "clone");
	git(tmp, "init", "-q", origin);
	git(origin, "config", "user.name", "t");
	git(origin, "config", "user.email", "t@t");
	git(origin, "commit", "-q", "--allow-empty", "-m", "one");
	git(origin, "commit", "-q", "--allow-empty", "-m", "two");
	git(tmp, "clone", "-q", "--depth=1", `file://${origin}`, clone);
	fs.writeFileSync(path.join(clone, ".git/shallow.lock"), "");

	expect(() => git(clone, "fetch", "-q", "--unshallow")).toThrow(
		/shallow\.lock/,
	);
});
