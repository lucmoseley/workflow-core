// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defineTemplate } from "./lib/git-fixture.ts";
import type { RootReading } from "./lib/history-trim.js";
import {
	readBaseline,
	readRoots,
	recordReading,
	trimmedRoots,
} from "./lib/history-trim.js";
import { gitIn } from "./lib/repo-tree-testkit.ts";
import { runInProcess } from "./lib/run-in-process.js";
import { buildSeatEnv, seatDirs } from "./lib/seat-testkit.ts";

const SCRIPT = path.resolve(__dirname, "check-history-trim.js");

const readRoot = (seatDir: string) => readRoots([seatDir])[0];

const repoAndTreeTemplate = defineTemplate((at) => {
	const repo = path.join(at, "repo");
	fs.mkdirSync(repo);
	const git = (...args: string[]) =>
		execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" });
	git("init", "-q");
	fs.copyFileSync(
		path.resolve(__dirname, "..", ".gitignore"),
		path.join(repo, ".gitignore"),
	);
	git("add", ".gitignore");
	git(
		"-c",
		"user.email=t@example.com",
		"-c",
		"user.name=t",
		"commit",
		"-qm",
		"base",
	);
	git("worktree", "add", "-q", "--detach", path.join(at, "tree"));
});

let home: string;
const HOUR = 36e5;
const NOW = Date.parse("2026-09-02T12:00:00Z");

const history = (dir: string, timestampsMs: number[]) => {
	fs.mkdirSync(path.join(home, dir), { recursive: true });
	fs.writeFileSync(
		path.join(home, dir, "history.jsonl"),
		timestampsMs
			.map((t) =>
				JSON.stringify({ display: "x", timestamp: t, sessionId: "s" }),
			)
			.join("\n") + (timestampsMs.length > 0 ? "\n" : ""),
	);
};

beforeEach(() => {
	home = fs.mkdtempSync(path.join(os.tmpdir(), "history-trim-"));
});
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

describe("one seat's reading", () => {
	it("reads the oldest timestamp and the line count", () => {
		history(".claude", [NOW - 5 * HOUR, NOW - 20 * HOUR, NOW - HOUR]);
		const r = readRoot(path.join(home, ".claude"));
		expect(r).toEqual({
			dir: ".claude",
			state: "ok",
			oldestMs: NOW - 20 * HOUR,
			lineCount: 3,
		});
	});

	it("reads a missing file as absent, never as unreadable", () => {
		expect(readRoot(path.join(home, ".claude"))).toEqual({
			dir: ".claude",
			state: "absent",
			oldestMs: null,
			lineCount: null,
		});
	});

	it("reads an empty file as ok with zero lines, not as unreadable", () => {
		history(".claude", []);
		expect(readRoot(path.join(home, ".claude"))).toEqual({
			dir: ".claude",
			state: "ok",
			oldestMs: null,
			lineCount: 0,
		});
	});

	it("reads a file with lines but no parseable timestamp as unreadable", () => {
		fs.mkdirSync(path.join(home, ".claude"), { recursive: true });
		fs.writeFileSync(
			path.join(home, ".claude", "history.jsonl"),
			'not json at all\n{"display":"x"}\n',
		);
		const r = readRoot(path.join(home, ".claude"));
		expect(r.state).toBe("unreadable");
		expect(r.oldestMs).toBeNull();
	});

	it("reads a real read error as unreadable, distinct from the ENOENT absent case", () => {
		fs.mkdirSync(path.join(home, ".claude", "history.jsonl"), {
			recursive: true,
		});
		expect(readRoot(path.join(home, ".claude"))).toEqual({
			dir: ".claude",
			state: "unreadable",
			oldestMs: null,
			lineCount: null,
		});
	});

	it("skips an unparseable line but still finds the oldest good one", () => {
		fs.mkdirSync(path.join(home, ".claude"), { recursive: true });
		fs.writeFileSync(
			path.join(home, ".claude", "history.jsonl"),
			`garbage\n${JSON.stringify({ timestamp: NOW - 10 * HOUR })}\n`,
		);
		const r = readRoot(path.join(home, ".claude"));
		expect(r).toEqual({
			dir: ".claude",
			state: "ok",
			oldestMs: NOW - 10 * HOUR,
			lineCount: 2,
		});
	});

	it("counts a line a crash zeroed whole, and a zeroed line it still reads, once each (#5775)", () => {
		fs.mkdirSync(path.join(home, ".claude"), { recursive: true });
		fs.writeFileSync(
			path.join(home, ".claude", "history.jsonl"),
			`${JSON.stringify({ timestamp: NOW - 10 * HOUR })}\n\0\0\0\n\0\0${JSON.stringify({ timestamp: NOW - 20 * HOUR })}\n`,
		);
		expect(readRoot(path.join(home, ".claude"))).toEqual({
			dir: ".claude",
			state: "ok",
			oldestMs: NOW - 20 * HOUR,
			lineCount: 3,
		});
	});
});

describe("readRoots", () => {
	it("reads every seat directory it is given", () => {
		history(".claude", [NOW]);
		history(".claude3", [NOW]);
		const roots: { dir: string; state: string }[] = readRoots(seatDirs(home));
		expect(roots.map((r) => r.dir)[0]).toBe(".claude");
		expect(roots.find((r) => r.dir === ".claude2")?.state).toBe("absent");
		expect(roots.find((r) => r.dir === ".claude3")?.state).toBe("ok");
	});
});

describe("trimmedRoots", () => {
	it("reports nothing with no baseline at all — the first-ever run", () => {
		history(".claude", [NOW - 5 * HOUR]);
		const roots = readRoots(seatDirs(home));
		expect(trimmedRoots(roots, null)).toEqual([]);
	});

	it("reports nothing where the baseline itself could not be read", () => {
		history(".claude", [NOW - 5 * HOUR]);
		const roots = readRoots(seatDirs(home));
		expect(trimmedRoots(roots, undefined)).toEqual([]);
	});

	it("reports nothing where the oldest timestamp held steady or moved back", () => {
		const baseline: Record<string, RootReading> = {
			".claude": {
				dir: ".claude",
				state: "ok",
				oldestMs: NOW - 20 * HOUR,
				lineCount: 5,
			},
		};
		history(".claude", [NOW - 20 * HOUR]);
		expect(trimmedRoots(readRoots(seatDirs(home)), baseline)).toEqual([]);
	});

	it("reports a root whose oldest timestamp moved forward — the trim signature", () => {
		const baseline: Record<string, RootReading> = {
			".claude": {
				dir: ".claude",
				state: "ok",
				oldestMs: NOW - 20 * HOUR,
				lineCount: 5,
			},
		};
		history(".claude", [NOW - 3 * HOUR]);
		const trimmed = trimmedRoots(readRoots(seatDirs(home)), baseline);
		expect(trimmed).toEqual([
			{
				dir: ".claude",
				priorOldestMs: NOW - 20 * HOUR,
				newOldestMs: NOW - 3 * HOUR,
			},
		]);
	});

	it("never reports a root the baseline never read as ok — a prior unread carries no signal", () => {
		const baseline: Record<string, RootReading> = {
			".claude": {
				dir: ".claude",
				state: "unreadable",
				oldestMs: null,
				lineCount: null,
			},
		};
		history(".claude", [NOW - HOUR]);
		expect(trimmedRoots(readRoots(seatDirs(home)), baseline)).toEqual([]);
	});

	it("never reports a root currently absent or unreadable, whatever the baseline says", () => {
		const baseline: Record<string, RootReading> = {
			".claude": {
				dir: ".claude",
				state: "ok",
				oldestMs: NOW - 20 * HOUR,
				lineCount: 5,
			},
		};
		expect(trimmedRoots(readRoots(seatDirs(home)), baseline)).toEqual([]);
	});
});

describe("the watch-file reading", () => {
	it("records once and then throttles inside the window", () => {
		const watch = path.join(home, "w.jsonl");
		history(".claude", [NOW - HOUR]);
		const roots = readRoots(seatDirs(home));
		expect(recordReading(roots, NOW, watch)).toBe("recorded");
		expect(recordReading(roots, NOW + 6 * HOUR, watch)).toBe("throttled");
		expect(recordReading(roots, NOW + 25 * HOUR, watch)).toBe("recorded");
		const lines = fs.readFileSync(watch, "utf8").trim().split("\n");
		expect(lines).toHaveLength(2);
	});

	it("round-trips through readBaseline as the newest recorded line", () => {
		const watch = path.join(home, "w.jsonl");
		history(".claude", [NOW - 20 * HOUR]);
		recordReading(readRoots(seatDirs(home)), NOW, watch);
		history(".claude", [NOW - 3 * HOUR]);
		recordReading(readRoots(seatDirs(home)), NOW + 25 * HOUR, watch);
		const baseline = readBaseline(watch);
		expect(baseline?.[".claude"].oldestMs).toBe(NOW - 3 * HOUR);
	});

	it("reads no baseline where the watch file does not exist", () => {
		expect(readBaseline(path.join(home, "nope.jsonl"))).toBeNull();
	});

	it("reads undefined, never null, where the watch file exists but its newest line will not parse", () => {
		const watch = path.join(home, "w.jsonl");
		fs.writeFileSync(watch, "not json at all\n");
		expect(readBaseline(watch)).toBeUndefined();
	});

	it("reads undefined where the watch file's newest line is a record a crash zeroed whole (#5775)", () => {
		const watch = path.join(home, "w.jsonl");
		history(".claude", [NOW - 20 * HOUR]);
		recordReading(readRoots(seatDirs(home)), NOW, watch);
		fs.appendFileSync(watch, "\0\0\0\0\n");
		expect(readBaseline(watch)).toBeUndefined();
	});

	it("reads undefined where the watch file cannot be read at all", () => {
		const watch = path.join(home, "w.jsonl");
		fs.mkdirSync(watch);
		expect(readBaseline(watch)).toBeUndefined();
	});
});

describe("end to end", () => {
	const run = (env: Record<string, string>, args: string[] = ["--write"]) =>
		runInProcess(SCRIPT, args, {
			env: {
				...process.env,
				HOME: home,
				...buildSeatEnv(home),
				WFC_HISTORY_TRIM_WATCH: path.join(home, "w.jsonl"),
				WFC_NOW: new Date(NOW).toISOString(),
				...env,
			},
		});

	it("SKIPs where no seat root holds a history.jsonl at all", () => {
		const r = run({});
		expect(r.status).toBe(0);
		expect(r.stderr).toMatch(/SKIP/);
		expect(r.stderr).toMatch(/no Claude Code seat directory/);
	});

	it("is OK on a first-ever run — nothing to compare against yet", () => {
		history(".claude", [NOW - 5 * HOUR]);
		const r = run({});
		expect(r.status).toBe(0);
		expect(r.stderr).not.toMatch(/HISTORY TRIMMED/);
		expect(r.stderr).toMatch(/baseline/);
	});

	it("warns and names the root when the oldest line has moved forward", () => {
		const watch = path.join(home, "w.jsonl");
		history(".claude", [NOW - 40 * HOUR]);
		run({ WFC_HISTORY_TRIM_WATCH: watch });
		history(".claude", [NOW - 2 * HOUR]);
		const r = run({
			WFC_HISTORY_TRIM_WATCH: watch,
			WFC_NOW: new Date(NOW + 25 * HOUR).toISOString(),
		});
		expect(r.stderr).toMatch(/HISTORY TRIMMED \(1\)/);
		expect(r.stderr).toMatch(/\.claude/);
		expect(r.status).toBe(0);
	});

	it("never fires where a root is unreadable rather than trimmed", () => {
		const watch = path.join(home, "w.jsonl");
		history(".claude", [NOW - 40 * HOUR]);
		run({ WFC_HISTORY_TRIM_WATCH: watch });
		fs.writeFileSync(path.join(home, ".claude", "history.jsonl"), "garbage\n");
		const r = run({
			WFC_HISTORY_TRIM_WATCH: watch,
			WFC_NOW: new Date(NOW + 25 * HOUR).toISOString(),
		});
		expect(r.stderr).not.toMatch(/HISTORY TRIMMED/);
		expect(r.stderr).toMatch(/unreadable/);
		expect(r.status).toBe(0);
	});

	it("names a root new — present now, absent from the baseline — never as trimmed", () => {
		const watch = path.join(home, "w.jsonl");
		history(".claude", [NOW - 40 * HOUR]);
		run({ WFC_HISTORY_TRIM_WATCH: watch });
		history(".claude", [NOW - 40 * HOUR]);
		history(".claude2", [NOW - 3 * HOUR]);
		const r = run({
			WFC_HISTORY_TRIM_WATCH: watch,
			WFC_NOW: new Date(NOW + 25 * HOUR).toISOString(),
		});
		expect(r.stderr).toMatch(/NEW ROOT\(S\) \(1\)/);
		expect(r.stderr).toMatch(/\.claude2/);
		expect(r.stderr).not.toMatch(/HISTORY TRIMMED/);
	});

	it("BROKENs, never silently re-baselining, where the watch file exists but its newest line will not parse", () => {
		const watch = path.join(home, "w.jsonl");
		fs.writeFileSync(watch, "not json\n");
		history(".claude", [NOW - HOUR]);
		const r = run({ WFC_HISTORY_TRIM_WATCH: watch });
		expect(r.status).toBe(2);
		expect(r.stderr).toMatch(/could not read the prior recording/);
	});

	it("records nothing without --write, and says --write records it (#4449)", () => {
		const watch = path.join(home, "w.jsonl");
		history(".claude", [NOW - 5 * HOUR]);
		const r = run({ WFC_HISTORY_TRIM_WATCH: watch }, []);
		expect(r.status).toBe(0);
		expect(fs.existsSync(watch)).toBe(false);
		expect(fs.existsSync(`${watch}.stamp`)).toBe(false);
		expect(r.stderr).toContain("`--write` records it");
	});

	describe("the dirtied() notice (mantahostels#2665)", () => {
		it("stays silent where the reading landed — the ledger asks nothing of the reader", () => {
			const watch = path.join(home, "w.jsonl");
			history(".claude", [NOW - 5 * HOUR]);
			const r = run({ WFC_HISTORY_TRIM_WATCH: watch });
			expect(r.status).toBe(0);
			expect(fs.readFileSync(watch, "utf8").trim().split("\n")).toHaveLength(1);
			expect(r.stderr.trim().split("\n").at(-1)).toMatch(/^OK:/);
		});

		it("stays silent on a throttled run — nothing was attempted", () => {
			const watch = path.join(home, "w.jsonl");
			history(".claude", [NOW - 5 * HOUR]);
			run({ WFC_HISTORY_TRIM_WATCH: watch });
			const r = run({
				WFC_HISTORY_TRIM_WATCH: watch,
				WFC_NOW: new Date(NOW + 6 * HOUR).toISOString(),
			});
			expect(r.status).toBe(0);
			expect(r.stderr.trim().split("\n").at(-1)).toMatch(/^OK:/);
			expect(r.stderr).not.toMatch(/reading is lost/);
		});

		it("says the reading is lost where the append failed — the watch file's directory does not exist", () => {
			const watch = path.join(home, "no-such-dir", "w.jsonl");
			history(".claude", [NOW - 5 * HOUR]);
			const r = run({ WFC_HISTORY_TRIM_WATCH: watch });
			expect(r.status).toBe(0);
			const lines = r.stderr.trim().split("\n");
			expect(lines.at(-1)).toBe(
				`${watch} could not be appended to just now — today's reading is lost.`,
			);
		});
	});

	it("records into the host's marker store from a linked worktree, leaving both trees clean (#4465)", () => {
		repoAndTreeTemplate.instantiate(home);
		const repo = path.join(home, "repo");
		const tree = path.join(home, "tree");
		const git = (...args: string[]) => gitIn(repo, ...args);
		history(".claude", [NOW - 5 * HOUR]);
		const env: Record<string, string | undefined> = {
			...process.env,
			HOME: home,
			...buildSeatEnv(home),
			WFC_NOW: new Date(NOW).toISOString(),
			CLAUDE_PROJECT_DIR: repo,
		};
		delete env.WFC_HISTORY_TRIM_WATCH;
		const r = runInProcess(SCRIPT, ["--write"], { cwd: tree, env });
		expect(r.status).toBe(0);
		expect(
			fs.existsSync(
				path.join(repo, ".claude/tmp/markers/.history-trim-watch.jsonl"),
			),
		).toBe(true);
		expect(git("status", "--porcelain")).toBe("");
		expect(gitIn(tree, "status", "--porcelain")).toBe("");
	});

	describe("--notify, held ready for a hook nothing wires yet", () => {
		it("says nothing while nothing has trimmed", () => {
			history(".claude", [NOW - 5 * HOUR]);
			const r = run({}, ["--notify"]);
			expect(r.status).toBe(0);
			expect(r.stdout).toBe("");
			expect(r.stderr).toBe("");
		});

		it("puts the trimming notice on stdout under --notify, not stderr", () => {
			const watch = path.join(home, "w.jsonl");
			history(".claude", [NOW - 40 * HOUR]);
			run({ WFC_HISTORY_TRIM_WATCH: watch });
			history(".claude", [NOW - 2 * HOUR]);
			const r = run(
				{
					WFC_HISTORY_TRIM_WATCH: watch,
					WFC_NOW: new Date(NOW + 25 * HOUR).toISOString(),
				},
				["--notify"],
			);
			expect(r.stdout).toMatch(/HISTORY TRIMMED/);
			expect(r.status).toBe(0);
		});
	});
});
