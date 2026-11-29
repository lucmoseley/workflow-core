// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const { readQueuedCitations } = createRequire(__filename)(
	"./queued-citations.js",
);

let base: string;
let work: string;
let reader: string;

const gitIn = (cwd: string, ...args: string[]) =>
	execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...args], {
		cwd,
		encoding: "utf8",
	}).trim();

const commit = (message: string, date?: string) => {
	fs.appendFileSync(path.join(work, "a.txt"), `${message}\n`);
	gitIn(work, "add", "-A");
	const env = date
		? { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date }
		: process.env;
	execFileSync(
		"git",
		["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", message],
		{ cwd: work, env },
	);
	return gitIn(work, "rev-parse", "HEAD");
};

const queued = () => {
	const r = readQueuedCitations(reader);
	if (!r.ok) throw new Error(r.why);
	return [...r.issues].sort((a: number, b: number) => a - b);
};

beforeEach(() => {
	base = fs.realpathSync(
		fs.mkdtempSync(path.join(os.tmpdir(), "queued-citations-")),
	);
	const remote = path.join(base, "remote.git");
	work = path.join(base, "work");
	reader = path.join(base, "reader");
	gitIn(base, "init", "-q", "--bare", "-b", "main", remote);
	gitIn(base, "init", "-q", "-b", "main", work);
	gitIn(work, "remote", "add", "origin", remote);
	commit("Start");
	gitIn(work, "push", "-q", "origin", "main");
	gitIn(base, "clone", "-q", remote, reader);
});

afterEach(() => {
	fs.rmSync(base, { recursive: true, force: true });
});

describe("readQueuedCitations (#5965)", () => {
	it("names no issue while no queue ref is live", () => {
		expect(queued()).toEqual([]);
	});

	it("names each issue a queued commit off main cites, in its subject or body, fetching what the reader lacks", () => {
		gitIn(work, "checkout", "-qb", "implement-12-abc");
		commit("Fix the thing (#12)\n\nAlso touches #30.");
		commit("Merge remote-tracking branch 'origin/main' into HEAD");
		gitIn(
			work,
			"push",
			"-q",
			"origin",
			"HEAD:refs/heads/queue/implement-12-abc",
		);
		expect(queued()).toEqual([12, 30]);
	});

	it("names none whose commit main already holds under its own hash", () => {
		gitIn(work, "checkout", "-qb", "implement-12-abc");
		commit("Fix the thing (#12)");
		gitIn(work, "push", "-q", "origin", "HEAD:refs/heads/main");
		gitIn(
			work,
			"push",
			"-q",
			"origin",
			"HEAD:refs/heads/queue/implement-12-abc",
		);
		expect(queued()).toEqual([]);
	});

	it("names none whose commit main holds rewritten, under its author time and subject", () => {
		const at = "2026-11-01T10:00:00Z";
		gitIn(work, "checkout", "-qb", "implement-12-abc");
		commit("Fix the thing (#12)", at);
		gitIn(
			work,
			"push",
			"-q",
			"origin",
			"HEAD:refs/heads/queue/implement-12-abc",
		);
		gitIn(work, "checkout", "-q", "main");
		commit("Neighbour's work");
		commit("Fix the thing (#12)", at);
		gitIn(work, "push", "-q", "origin", "main");
		expect(queued()).toEqual([]);
	});

	it("answers not-ok where the remote cannot be read", () => {
		gitIn(reader, "remote", "set-url", "origin", path.join(base, "gone.git"));
		const r = readQueuedCitations(reader);
		expect(r.ok).toBe(false);
	});
});
