// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defineTemplate } from "./git-fixture";
import { noop } from "./noop.js";
import { runInProcess } from "./run-in-process.js";

const { earliestStart, sweepScratch, writtenAtMs } = require("./scratch-sweep");

const NOW = Date.parse("2026-08-31T12:00:00.000Z");
const HOUR = 60 * 60 * 1000;
const SCRATCH_FLOOR = 24 * HOUR;
const RESEARCH_FLOOR = 7 * 24 * HOUR;

const roots: string[] = [];

function freshDir(): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "scratch-sweep-"));
	roots.push(dir);
	return dir;
}

function aged(dir: string, rel: string, ageMs: number): string {
	const full = path.join(dir, rel);
	fs.mkdirSync(path.dirname(full), { recursive: true });
	fs.writeFileSync(full, "x");
	const t = (NOW - ageMs) / 1000;
	fs.utimesSync(full, t, t);
	return full;
}

function ageDir(dir: string, rel: string, ageMs: number): void {
	const t = (NOW - ageMs) / 1000;
	fs.utimesSync(path.join(dir, rel), t, t);
}

function readMtime(full: string): number | null {
	try {
		return fs.lstatSync(full).mtimeMs;
	} catch {
		return null;
	}
}

const buildStarted = (...ageMs: number[]) => ({
	agents: ageMs.map((a, i) => ({ sessionId: `s${i}`, startedAt: NOW - a })),
});

const refused = { why: "`claude agents --json` would not run (ENOENT)" };

const discardFault = noop;

type Logged = [string, Error];

function run(
	dir: string,
	readAgents: () => unknown,
	logged: Logged[] = [],
): ReturnType<typeof sweepScratch> {
	return sweepScratch({
		dir,
		now: NOW,
		readAgents,
		logError: (where: string, err: Error) => logged.push([where, err]),
		timeOf: readMtime,
	});
}

afterEach(() => {
	for (const r of roots.splice(0))
		fs.rmSync(r, { recursive: true, force: true });
});

describe("the age limb", () => {
	it("deletes a file older than 24 hours", () => {
		const dir = freshDir();
		const f = aged(dir, "stale.out", 25 * HOUR);
		expect(run(dir, () => buildStarted(1 * HOUR)).deleted).toEqual([f]);
		expect(fs.existsSync(f)).toBe(false);
	});

	it("keeps a file younger than 24 hours", () => {
		const dir = freshDir();
		aged(dir, "stale.out", 25 * HOUR);
		const young = aged(dir, "fresh.out", 23 * HOUR);
		expect(run(dir, () => buildStarted(1 * HOUR)).deleted).not.toContain(young);
		expect(fs.existsSync(young)).toBe(true);
	});
});

describe("the boundary itself", () => {
	it("spares a file at exactly 24 hours and takes one a millisecond past", () => {
		const dir = freshDir();
		const on = aged(dir, "on-the-line.out", SCRATCH_FLOOR);
		const over = aged(dir, "over.out", SCRATCH_FLOOR + 1);
		expect(run(dir, () => buildStarted(1 * HOUR)).deleted).toEqual([over]);
		expect(fs.existsSync(on)).toBe(true);
	});

	it("spares a research file at exactly 7 days and takes one a millisecond past", () => {
		const dir = freshDir();
		const on = aged(dir, "research-on-the-line.md", RESEARCH_FLOOR);
		const over = aged(dir, "research-over.md", RESEARCH_FLOOR + 1);
		expect(run(dir, () => buildStarted(1 * HOUR)).deleted).toEqual([over]);
		expect(fs.existsSync(on)).toBe(true);
	});
});

describe("the recursion limb — mantahostels#2018's hazard file sits in a subdirectory", () => {
	it("deletes the must-clear case, `i1995/guard.before.test.ts`", () => {
		const dir = freshDir();
		const f = aged(dir, "i1995/guard.before.test.ts", 30 * HOUR);
		ageDir(dir, "i1995", 30 * HOUR);
		const out = run(dir, () => buildStarted(1 * HOUR));
		expect(out.deleted).toContain(f);
		expect(fs.existsSync(f)).toBe(false);
	});

	it("removes the directory the walk emptied, and keeps one still holding a survivor", () => {
		const dir = freshDir();
		aged(dir, "empty-me/old.txt", 30 * HOUR);
		ageDir(dir, "empty-me", 30 * HOUR);
		aged(dir, "keep-me/old.txt", 30 * HOUR);
		aged(dir, "keep-me/new.txt", 1 * HOUR);
		ageDir(dir, "keep-me", 30 * HOUR);

		run(dir, () => buildStarted(1 * HOUR));
		expect(fs.existsSync(path.join(dir, "empty-me"))).toBe(false);
		expect(fs.existsSync(path.join(dir, "keep-me"))).toBe(true);
		expect(fs.existsSync(path.join(dir, "keep-me/new.txt"))).toBe(true);
	});

	it("sees an aged candidate that only a subdirectory holds", () => {
		const dir = freshDir();
		aged(dir, "nested/deep/old.txt", 30 * HOUR);
		expect(run(dir, () => buildStarted(40 * HOUR)).readOracle).toBe(true);
	});
});

describe("the liveness limb", () => {
	it("keeps an aged file while a live session's startedAt predates its mtime", () => {
		const dir = freshDir();
		const f = aged(dir, "held.out", 30 * HOUR);
		expect(run(dir, () => buildStarted(40 * HOUR)).deleted).toEqual([]);
		expect(fs.existsSync(f)).toBe(true);
	});

	it("spares on the EARLIEST session, not on all of them", () => {
		const dir = freshDir();
		const f = aged(dir, "held.out", 30 * HOUR);
		expect(
			run(dir, () => buildStarted(1 * HOUR, 40 * HOUR, 2 * HOUR)).deleted,
		).toEqual([]);
		expect(fs.existsSync(f)).toBe(true);
	});

	it("deletes where every live session started after the mtime", () => {
		const dir = freshDir();
		const f = aged(dir, "orphan.out", 30 * HOUR);
		expect(run(dir, () => buildStarted(29 * HOUR, 2 * HOUR)).deleted).toEqual([
			f,
		]);
	});
});

describe("research artefacts keep their own 7-day floor", () => {
	it("keeps a `research-*` file older than 24 hours", () => {
		const dir = freshDir();
		const f = aged(dir, "research-suite-run-demand.md", 48 * HOUR);
		expect(run(dir, () => buildStarted(1 * HOUR)).deleted).toEqual([]);
		expect(fs.existsSync(f)).toBe(true);
	});

	it("deletes a `research-*` file older than 7 days", () => {
		const dir = freshDir();
		const f = aged(dir, "research-old.md", RESEARCH_FLOOR + HOUR);
		expect(run(dir, () => buildStarted(1 * HOUR)).deleted).toEqual([f]);
	});

	it("does not pay the oracle for a research file inside its floor", () => {
		const dir = freshDir();
		aged(dir, "research-recent.md", 48 * HOUR);
		expect(run(dir, () => buildStarted(1 * HOUR)).readOracle).toBe(false);
	});

	it("keeps a file nested under a `research-*` folder at 48 hours, and deletes it past 7 days (#3292)", () => {
		const young = freshDir();
		const f = aged(young, "research-x/sub/sessions.csv", 48 * HOUR);
		const stale = aged(young, "stale.out", 25 * HOUR);
		const r = run(young, () => buildStarted(1 * HOUR));
		expect(r.deleted).toContain(stale);
		expect(r.deleted).not.toContain(f);
		expect(fs.existsSync(f)).toBe(true);

		const old = freshDir();
		const g = aged(old, "research-x/sub/sessions.csv", RESEARCH_FLOOR + HOUR);
		expect(run(old, () => buildStarted(1 * HOUR)).deleted).toEqual([g]);
	});

	it("does not pay the oracle for a file nested under a `research-*` folder inside its floor (#3292)", () => {
		const dir = freshDir();
		aged(dir, "research-x/sub/sessions.csv", 48 * HOUR);
		ageDir(dir, "research-x/sub", 48 * HOUR);
		ageDir(dir, "research-x", 48 * HOUR);
		expect(run(dir, () => buildStarted(1 * HOUR)).readOracle).toBe(false);
	});
});

describe("a dispatched agent's evidence keeps the 7-day floor (#1009)", () => {
	it("keeps a file with `research` mid-name at 48 hours, and deletes it past 7 days", () => {
		const young = freshDir();
		const f = aged(young, "hw-routes-research.md", 48 * HOUR);
		aged(young, "stale.out", 25 * HOUR);
		expect(run(young, () => buildStarted(1 * HOUR)).deleted).not.toContain(f);
		expect(fs.existsSync(f)).toBe(true);

		const old = freshDir();
		const g = aged(old, "hw-routes-research.md", RESEARCH_FLOOR + HOUR);
		expect(run(old, () => buildStarted(1 * HOUR)).deleted).toEqual([g]);
	});

	it("keeps a guard-supplied `agents/` artefact at 48 hours, and clears it and its directory past 7 days", () => {
		const young = freshDir();
		const f = aged(young, "agents/x-1234abcd.md", 48 * HOUR);
		ageDir(young, "agents", 48 * HOUR);
		aged(young, "stale.out", 25 * HOUR);
		expect(run(young, () => buildStarted(1 * HOUR)).deleted).not.toContain(f);
		expect(fs.existsSync(f)).toBe(true);

		const old = freshDir();
		const g = aged(old, "agents/x-1234abcd.md", RESEARCH_FLOOR + HOUR);
		ageDir(old, "agents", RESEARCH_FLOOR + HOUR);
		const out = run(old, () => buildStarted(1 * HOUR));
		expect(out.deleted).toEqual([g, path.join(old, "agents")]);
	});

	it("keeps a nested `agents/` file, but not one under a non-top-level `agents/`", () => {
		const dir = freshDir();
		const kept = aged(dir, "agents/sub/x.md", 48 * HOUR);
		ageDir(dir, "agents/sub", 48 * HOUR);
		ageDir(dir, "agents", 48 * HOUR);
		const gone = aged(dir, "i1995/agents/y.md", 48 * HOUR);
		const out = run(dir, () => buildStarted(1 * HOUR));
		expect(fs.existsSync(kept)).toBe(true);
		expect(out.deleted).toContain(gone);
	});

	it("still deletes ordinary review and concision scratch at 48 hours", () => {
		const dir = freshDir();
		const review = aged(dir, "review-spec-abc.md", 48 * HOUR);
		const concision = aged(dir, "concision-x.md", 48 * HOUR);
		const out = run(dir, () => buildStarted(1 * HOUR));
		expect(out.deleted).toEqual(expect.arrayContaining([review, concision]));
	});

	it("does not pay the oracle for 48-hour-old `agents/` or `*research*` files", () => {
		const dir = freshDir();
		aged(dir, "agents/x-1234abcd.md", 48 * HOUR);
		ageDir(dir, "agents", 48 * HOUR);
		aged(dir, "hw-routes-research.md", 48 * HOUR);
		let read = false;
		const out = run(dir, () => {
			read = true;
			return buildStarted(1 * HOUR);
		});
		expect(out.readOracle).toBe(false);
		expect(read).toBe(false);
	});
});

describe("the marker directory is exempt (F8, mantahostels#3515)", () => {
	it("never deletes a file under markers/, however old, with no live session", () => {
		const dir = freshDir();
		const f = aged(
			dir,
			"markers/.hook-ran-guard-fake-longgone",
			30 * 24 * HOUR,
		);
		expect(run(dir, () => buildStarted(1 * HOUR)).deleted).toEqual([]);
		expect(fs.existsSync(f)).toBe(true);
	});

	it("never recurses into markers/ at all — a nested aged file survives too", () => {
		const dir = freshDir();
		const f = aged(
			dir,
			"markers/.hook-breadcrumbs/.hook-ran-guard-fake-longgone",
			30 * 24 * HOUR,
		);
		expect(run(dir, () => buildStarted(1 * HOUR)).deleted).toEqual([]);
		expect(fs.existsSync(f)).toBe(true);
	});

	it("the identical fixture, placed outside markers/, is swept — proving the exemption above is not vacuous", () => {
		const dir = freshDir();
		const f = aged(dir, ".hook-ran-guard-fake-longgone", 30 * 24 * HOUR);
		expect(run(dir, () => buildStarted(1 * HOUR)).deleted).toEqual([f]);
		expect(fs.existsSync(f)).toBe(false);
	});

	it("still sweeps an ordinary scratch file sitting beside markers/", () => {
		const dir = freshDir();
		aged(dir, "markers/.hook-ran-guard-fake-longgone", 30 * 24 * HOUR);
		const f = aged(dir, "throwaway.out", 25 * HOUR);
		expect(run(dir, () => buildStarted(1 * HOUR)).deleted).toEqual([f]);
		expect(fs.existsSync(f)).toBe(false);
	});
});

describe("an unreadable oracle", () => {
	it("deletes nothing and logs", () => {
		const dir = freshDir();
		const f = aged(dir, "stale.out", 30 * HOUR);
		const logged: Logged[] = [];
		const out = run(dir, () => refused, logged);
		expect(out.deleted).toEqual([]);
		expect(out.why).toBe(refused.why);
		expect(fs.existsSync(f)).toBe(true);
		expect(logged).toHaveLength(1);
		expect(logged[0][0]).toBe("sweepScratch");
		expect(logged[0][1].message).toBe(refused.why);
	});

	it("counts a record with no readable startedAt as doubt, sparing everything", () => {
		const dir = freshDir();
		const f = aged(dir, "stale.out", 30 * HOUR);
		const out = run(dir, () => ({
			agents: [{ sessionId: "a", startedAt: NOW - HOUR }, { sessionId: "b" }],
		}));
		expect(out.deleted).toEqual([]);
		expect(fs.existsSync(f)).toBe(true);
	});

	it("turns an oracle that THROWS into the same refusal, not into a crash, logging the thrown message", () => {
		const dir = freshDir();
		const f = aged(dir, "stale.out", 30 * HOUR);
		const logged: Logged[] = [];
		const out = run(
			dir,
			() => {
				throw new Error("the daemon went away");
			},
			logged,
		);
		expect(out.deleted).toEqual([]);
		expect(fs.existsSync(f)).toBe(true);
		expect(logged[0][1].message).toContain("the daemon went away");
	});

	it("logs and sweeps nothing when no oracle was passed at all", () => {
		const dir = freshDir();
		aged(dir, "stale.out", 30 * HOUR);
		const logged: Logged[] = [];
		const out = sweepScratch({
			dir,
			now: NOW,
			logError: (where: string, err: Error) => logged.push([where, err]),
			timeOf: readMtime,
		});
		expect(out.deleted).toEqual([]);
		expect(logged[0][1].message).toBe("no liveness oracle was passed");
	});
});

describe("the oracle read is not paid without a candidate", () => {
	it("skips the oracle when nothing is aged", () => {
		const dir = freshDir();
		aged(dir, "fresh.out", 2 * HOUR);
		let calls = 0;
		const out = run(dir, () => {
			calls += 1;
			return buildStarted(1 * HOUR);
		});
		expect(calls).toBe(0);
		expect(out.readOracle).toBe(false);
	});

	it("reads it once when one exists", () => {
		const dir = freshDir();
		aged(dir, "stale.out", 30 * HOUR);
		let calls = 0;
		const out = run(dir, () => {
			calls += 1;
			return buildStarted(1 * HOUR);
		});
		expect(calls).toBe(1);
		expect(out.readOracle).toBe(true);
	});

	it("skips the oracle for a missing directory", () => {
		let calls = 0;
		const out = run(path.join(freshDir(), "never-made"), () => {
			calls += 1;
			return buildStarted(1 * HOUR);
		});
		expect(calls).toBe(0);
		expect(out.deleted).toEqual([]);
	});
});

describe("what the walk cannot do, it records", () => {
	it("clears an aged empty directory, which no file inside can trigger", () => {
		const dir = freshDir();
		fs.mkdirSync(path.join(dir, "emptied"));
		ageDir(dir, "emptied", 30 * HOUR);
		expect(run(dir, () => buildStarted(1 * HOUR)).readOracle).toBe(true);
		expect(fs.existsSync(path.join(dir, "emptied"))).toBe(false);
	});

	it("deletes an aged symlink rather than letting it immortalise its directory", () => {
		const dir = freshDir();
		fs.mkdirSync(path.join(dir, "linked"));
		const outside = path.join(dir, "..", "scratch-sweep-target");
		fs.writeFileSync(outside, "not ours");
		fs.symlinkSync(outside, path.join(dir, "linked", "link"));
		const t = (NOW - 30 * HOUR) / 1000;
		fs.lutimesSync(path.join(dir, "linked", "link"), t, t);
		ageDir(dir, "linked", 30 * HOUR);

		run(dir, () => buildStarted(1 * HOUR));
		expect(fs.existsSync(path.join(dir, "linked"))).toBe(false);
		expect(fs.existsSync(outside)).toBe(true);
		fs.rmSync(outside, { force: true });
	});

	it("logs a directory it cannot read, rather than retrying it in silence every session", () => {
		const dir = freshDir();
		aged(dir, "walled/old.txt", 30 * HOUR);
		ageDir(dir, "walled", 30 * HOUR);
		aged(dir, "reachable.out", 30 * HOUR);
		fs.chmodSync(path.join(dir, "walled"), 0o000);

		const logged: Logged[] = [];
		const out = run(dir, () => buildStarted(1 * HOUR), logged);
		fs.chmodSync(path.join(dir, "walled"), 0o755);
		expect(out.deleted).toContain(path.join(dir, "reachable.out"));
		expect(out.failed.join(" ")).toContain("walled");
		expect(logged).toHaveLength(1);
		expect(logged[0][1].message).toMatch(/could not sweep 1/);
	});

	it("records nothing where the whole directory is simply absent", () => {
		const out = run(path.join(freshDir(), "never-made"), () =>
			buildStarted(1 * HOUR),
		);
		expect(out.failed).toEqual([]);
	});
});

describe("the sweep-scratch program, which is what the session-start launcher runs", () => {
	const cli = (scratch: string, extraEnv: Record<string, string> = {}) => {
		const r = runInProcess(path.join(__dirname, "..", "sweep-scratch.js"), [], {
			env: { ...process.env, WFC_SCRATCH_DIR: scratch, ...extraEnv },
		});
		expect(r.status, r.stderr).toBe(0);
		return r.stdout;
	};

	function fakeClaudeBin(startedAtMs: number): string {
		const bin = path.join(freshDir(), "claude");
		const body = JSON.stringify([{ sessionId: "s0", startedAt: startedAtMs }]);
		fs.writeFileSync(bin, `#!/bin/sh\ncat <<'EOF'\n${body}\nEOF\nexit 0\n`);
		fs.chmodSync(bin, 0o755);
		return bin;
	}

	it("sweeps the directory WFC_SCRATCH_DIR names, and nothing else", () => {
		const dir = freshDir();
		const old = path.join(dir, "i1995", "guard.before.test.ts");
		fs.mkdirSync(path.dirname(old), { recursive: true });
		fs.writeFileSync(old, "x");
		const t = (Date.now() - 30 * HOUR) / 1000;
		fs.utimesSync(old, t, t);
		fs.utimesSync(path.dirname(old), t, t);
		const young = path.join(dir, "fresh.out");
		fs.writeFileSync(young, "x");
		const t2 = Date.now() / 1000;
		fs.utimesSync(young, t2, t2);
		const bin = fakeClaudeBin(Date.now());

		cli(dir, { WFC_CLAUDE_BIN: bin, WFC_SCRATCH_AGE_MTIME_ONLY: "1" });
		expect(fs.existsSync(old)).toBe(false);
		expect(fs.existsSync(young)).toBe(true);
	});

	it("says nothing and exits 0, a session start waiting on none of it", () => {
		expect(cli(freshDir())).toBe("");
	});

	it("exits 0 on a directory that does not exist", () => {
		expect(cli(path.join(freshDir(), "never-made"))).toBe("");
	});
});

describe("the write time userland cannot rewind (#1003)", () => {
	const day = 24 * HOUR;
	const gitAt = (cwd: string, ...args: string[]) =>
		execFileSync("git", args, {
			cwd,
			encoding: "buffer",
			env: {
				...process.env,
				GIT_AUTHOR_DATE: "2020-01-01T00:00:00Z",
				GIT_COMMITTER_DATE: "2020-01-01T00:00:00Z",
			},
		});
	const oldCommit = defineTemplate((dir) => {
		gitAt(dir, "init", "-q");
		fs.mkdirSync(path.join(dir, "r2"));
		fs.writeFileSync(path.join(dir, "r2", "page.html"), "<p>r2</p>");
		gitAt(dir, "add", "r2");
		gitAt(
			dir,
			"-c",
			"user.name=T",
			"-c",
			"user.email=t@example.com",
			"commit",
			"-qm",
			"r2",
		);
	});

	it("spares a fixture extracted by tar from an old commit, every session having started after that commit", () => {
		const repo = oldCommit.instantiate(freshDir());
		const git = (...args: string[]) => gitAt(repo, ...args);
		const archive = path.join(repo, "r2.tar");
		fs.writeFileSync(archive, git("archive", "HEAD", "r2"));

		const dir = freshDir();
		execFileSync("tar", ["-x", "-f", archive, "-C", dir]);
		const page = path.join(dir, "r2", "page.html");
		const commitMs = Date.parse("2020-01-01T00:00:00Z");
		expect(fs.lstatSync(page).mtimeMs).toBe(commitMs);

		const other = path.join(dir, "other.out");
		fs.writeFileSync(other, "x");
		const now = Date.now();
		const out = sweepScratch({
			dir,
			now,
			readAgents: () => ({
				agents: [{ sessionId: "s0", startedAt: commitMs + day }],
			}),
			logError: discardFault,
			timeOf: (full: string) => (full === other ? commitMs : writtenAtMs(full)),
		});
		expect(out.readOracle).toBe(true);
		expect(out.deleted).toEqual([other]);
		expect(fs.existsSync(page)).toBe(true);
	});

	it("spares an old-mtime, new-ctime entry in the pre-check and in the walk", () => {
		const dir = freshDir();
		const now = Date.now();
		const backdated = path.join(dir, "backdated.out");
		fs.writeFileSync(backdated, "x");
		const t = (now - 30 * HOUR) / 1000;
		fs.utimesSync(backdated, t, t);
		let calls = 0;
		const quiet = sweepScratch({
			dir,
			now,
			readAgents: () => {
				calls += 1;
				return buildStarted(1 * HOUR);
			},
			logError: discardFault,
		});
		expect(quiet.readOracle).toBe(false);
		expect(calls).toBe(0);

		const other = path.join(dir, "other.out");
		fs.writeFileSync(other, "x");
		const out = sweepScratch({
			dir,
			now,
			readAgents: () => ({
				agents: [{ sessionId: "s0", startedAt: now - 1 * HOUR }],
			}),
			logError: discardFault,
			timeOf: (full: string) =>
				full === other ? now - 30 * HOUR : writtenAtMs(full),
		});
		expect(out.readOracle).toBe(true);
		expect(out.deleted).toEqual([other]);
		expect(fs.existsSync(backdated)).toBe(true);
	});

	it("reads the later of mtime and ctime, and mtime alone under the suite's switch", () => {
		const dir = freshDir();
		const f = path.join(dir, "f.out");
		fs.writeFileSync(f, "x");
		const t = (Date.now() - 30 * HOUR) / 1000;
		fs.utimesSync(f, t, t);
		const st = fs.lstatSync(f);
		expect(writtenAtMs(f)).toBe(st.ctimeMs);
		vi.stubEnv("WFC_SCRATCH_AGE_MTIME_ONLY", "1");
		expect(writtenAtMs(f)).toBe(st.mtimeMs);
		expect(writtenAtMs(path.join(dir, "gone"))).toBeNull();
	});
});

describe("earliestStart", () => {
	it("is the minimum across the live records", () => {
		expect(earliestStart([{ startedAt: 5 }, { startedAt: 2 }])).toBe(2);
	});

	it("is -Infinity — spare everything — on an unreadable start time", () => {
		expect(earliestStart([{ startedAt: 5 }, { startedAt: "soon" }])).toBe(
			Number.NEGATIVE_INFINITY,
		);
	});

	it("is -Infinity on an empty list, never +Infinity, which condemns everything", () => {
		expect(earliestStart([])).toBe(Number.NEGATIVE_INFINITY);
	});
});

describe("the attachments directory is exempt (#4750)", () => {
	it("never deletes a file carried into attachments/, however old, with no live session", () => {
		const dir = freshDir();
		const f = aged(dir, "attachments/tmp/pasted-1.png", 30 * 24 * HOUR);
		expect(run(dir, () => buildStarted(1 * HOUR)).deleted).toEqual([]);
		expect(fs.existsSync(f)).toBe(true);
	});
});
