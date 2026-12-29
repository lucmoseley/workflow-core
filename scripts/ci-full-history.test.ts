// @vitest-environment node
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";

const CI = fs.readFileSync(
	path.resolve(__dirname, "../.github/workflows/ci.yml"),
	"utf8",
);

const runOf = (step: string) => {
	const after = CI.slice(CI.indexOf(`- name: ${step}\n`));
	const block = /\n {8}run: \|\n((?: {10}.*\n|\n)+)/.exec(after);
	if (!block) throw new Error(`no run block for step ${step}`);
	return block[1].replace(/^ {10}/gm, "");
};

let tmp: string;

beforeEach(() => {
	tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ci-full-history-"));
	fs.mkdirSync(path.join(tmp, ".git"));
});

afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

const fetchHistory = (hangs: string) => {
	const git = path.join(tmp, "git");
	fs.writeFileSync(
		git,
		`#!/bin/sh
echo x >> calls
[ -e .git/shallow.lock ] && exit 128
if ${hangs}; then : > .git/shallow.lock; exec sleep 30; fi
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

it("ends a stalled fetch, clears its lock and passes on the next attempt", () => {
	const r = fetchHistory('[ "$(wc -l < calls)" -eq 1 ]');
	expect(r.status).toBe(0);
	expect(r.calls).toBe(2);
	expect(r.stdout).toContain("attempt 1 of 2 ended 124");
	expect(r.stdout).toContain("attempt 2 of 2 ended 0");
});

it("fails where every attempt stalls, naming each", () => {
	const r = fetchHistory("true");
	expect(r.status).not.toBe(0);
	expect(r.stdout).toContain("attempt 1 of 2 ended 124");
	expect(r.stdout).toContain("attempt 2 of 2 ended 124");
});
