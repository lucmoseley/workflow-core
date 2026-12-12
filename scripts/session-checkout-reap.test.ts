// @vitest-environment node

import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerSession } from "./lib/arbiter-testkit.js";
import { deadPid } from "./lib/dead-pid-testkit.ts";
import { defineTemplate } from "./lib/git-fixture.ts";
import {
	FILED_DIR,
	markerName,
	readWorktreeEdits,
} from "./lib/orphan-filings.js";
import { runInProcess } from "./lib/run-in-process.js";
import { worktreeLabel } from "./lib/session-worktrees.js";
import {
	breakCanaryPath,
	editSettings,
	seedCanary,
} from "./lib/settings-lockout-testkit.ts";

const SCRIPT = path.resolve(__dirname, "session-checkout.js");
const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;

let tmp: string;
let main: string;
let seat: string;
let npmStub: string;
let held: ReturnType<typeof spawn>[] = [];

const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

const commitIn = (cwd: string, name: string, message: string) => {
	fs.writeFileSync(path.join(cwd, name), message);
	git(cwd, "add", "-A");
	git(
		cwd,
		"-c",
		"user.email=t@t",
		"-c",
		"user.name=t",
		"commit",
		"-qm",
		message,
	);
};

const GB = 2 ** 30;
const ROOMY_DISK = `${100 * GB}/${200 * GB}`;
const run = (args: string[], env: Record<string, string> = {}) =>
	runInProcess(SCRIPT, args, {
		cwd: main,
		env: {
			...process.env,
			CLAUDE_PROJECT_DIR: main,
			CLAUDE_CONFIG_DIR: seat,
			WFC_NPM: npmStub,
			WFC_MODULES: "",
			CLAUDE_CODE_SESSION_ID: "",
			WFC_DISK_FREE: ROOMY_DISK,
			XDG_CACHE_HOME: path.join(tmp, "xdg-cache"),
			...env,
		},
	});

const worktrees = () => path.join(main, ".claude", "worktrees");
const worktree = (name: string) => path.join(worktrees(), name);
const stores = () => path.join(worktrees(), ".dep-stores");

const cut = (name: string, holder = "") => {
	const r = run(["cut", name], { CLAUDE_CODE_SESSION_ID: holder });
	expect(r.status, r.stderr).toBe(0);
	return worktree(name);
};

const reap = (ahead = HOUR, ...flags: string[]) => {
	vi.setSystemTime(Date.now() + ahead);
	try {
		return run(["reap", ...flags]);
	} finally {
		vi.useRealTimers();
		vi.useFakeTimers({ toFake: ["Date"] });
	}
};

const registered = () =>
	git(main, "worktree", "list", "--porcelain")
		.split("\n")
		.filter((l) => l.startsWith("worktree "))
		.map((l) => l.slice("worktree ".length));

const recordJob = (
	id: string,
	cwd: string,
	state: string,
	updatedAt?: number,
) => {
	const dir = path.join(seat, "jobs", id);
	fs.mkdirSync(dir, { recursive: true });
	fs.writeFileSync(
		path.join(dir, "state.json"),
		JSON.stringify({
			sessionId: `${id}-session`,
			cwd,
			state,
			...(updatedAt === undefined
				? {}
				: { updatedAt: new Date(updatedAt).toISOString() }),
		}),
	);
};

const reapedRecord = () =>
	path.join(
		git(main, "rev-parse", "--git-common-dir"),
		"wfc-reaped-worktrees.jsonl",
	);

const holdProcess = (cwd: string, marker = "held") => {
	const child = spawn("sh", ["-c", "sleep 60", marker], {
		cwd,
		stdio: "ignore",
	});
	held.push(child);
	return child.pid as number;
};

const template = defineTemplate((dir) => {
	const bare = path.join(dir, "origin.git");
	const clone = path.join(dir, "main");
	git(dir, "init", "-q", "--bare", "-b", "main", bare);
	git(dir, "clone", "-q", bare, clone);
	fs.writeFileSync(
		path.join(clone, ".gitignore"),
		"/node_modules\n.claude/worktrees/\n",
	);
	fs.writeFileSync(path.join(clone, "package.json"), "{}\n");
	commitIn(clone, "package-lock.json", "lock-1\n");
	git(clone, "push", "-q", "origin", "HEAD:main");
});

beforeEach(() => {
	vi.useFakeTimers({ toFake: ["Date"] });
	tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "reap-")));
	template.instantiate(tmp);
	main = path.join(tmp, "main");
	seat = path.join(tmp, "seat");
	npmStub = path.join(tmp, "npm");
	fs.mkdirSync(seat);
	fs.writeFileSync(
		npmStub,
		"#!/bin/sh\nmkdir node_modules && cp package-lock.json node_modules/lock\n",
	);
	fs.chmodSync(npmStub, 0o755);
});

afterEach(() => {
	vi.useRealTimers();
	for (const child of held) child.kill();
	held = [];
	if (fs.existsSync(tmp)) execFileSync("chmod", ["-R", "u+w", tmp]);
	fs.rmSync(tmp, { recursive: true, force: true });
});

it("removes landed, clean worktrees of finished sessions, then the store none links any more", () => {
	const landed = cut("landed-work");
	const idle = cut("never-worked");
	const store = path.dirname(
		fs.realpathSync(path.join(landed, "node_modules")),
	);
	commitIn(landed, "package-lock.json", "lock-2\n");
	git(landed, "push", "-q", "origin", "HEAD:main");
	recordJob("j1", landed, "done", Date.now() - 4 * DAY);

	const r = reap();

	expect(r.status, r.stderr).toBe(0);
	expect(r.stderr).toContain(
		"removed landed worktrees: landed-work, never-worked",
	);
	expect(r.stderr).toContain(
		`removed unlinked dependency store: ${path.basename(store)}`,
	);
	expect(registered()).toEqual([main]);
	expect(fs.existsSync(landed)).toBe(false);
	expect(fs.existsSync(idle)).toBe(false);
	expect(fs.existsSync(store)).toBe(false);
	expect(fs.existsSync(stores())).toBe(true);
});

it("keeps the store for origin/main's lockfile though no worktree links it, for the next cut (#4318)", () => {
	const gone = cut("gone-session");
	const store = path.dirname(fs.realpathSync(path.join(gone, "node_modules")));

	const r = reap();

	expect(r.status, r.stderr).toBe(0);
	expect(r.stderr).toContain("removed landed worktree: gone-session");
	expect(r.stderr).not.toContain("removed unlinked dependency store");
	expect(fs.existsSync(path.join(store, "node_modules", "lock"))).toBe(true);
});

it("removes the build failure record of a store no cut can ask for, keeping origin/main's (#4318)", () => {
	const gone = cut("gone-session");
	const key = path.basename(
		path.dirname(fs.realpathSync(path.join(gone, "node_modules"))),
	);
	fs.writeFileSync(path.join(stores(), `.build-${key}.failed`), "kept\n");
	fs.writeFileSync(
		path.join(stores(), ".build-0123456789abcdef.failed"),
		"stale\n",
	);

	expect(reap().status).toBe(0);

	expect(fs.readdirSync(stores()).filter((n) => n.endsWith(".failed"))).toEqual(
		[`.build-${key}.failed`],
	);
});

it("reports a dead session's dirty or unlanded worktree with its idle time and last commit, removing neither", () => {
	const dirty = cut("dirty-work");
	const unlanded = cut("unlanded-work");
	fs.writeFileSync(path.join(dirty, "half.txt"), "half done");
	commitIn(unlanded, "mine.txt", "never pushed");

	const r = reap();

	expect(r.status, r.stderr).toBe(0);
	expect(r.stderr).toMatch(
		/stranded: dirty-work — 1 uncommitted path; idle \d+m; last commit [0-9a-f]+ lock-1 — its session is gone: land it with `cd \S+dirty-work && node scripts\/lib\/resolve-core\.js scripts\/session-checkout\.js land`, or, judged worthless, `git worktree remove --force \S+dirty-work`/,
	);
	expect(r.stderr).toMatch(
		/stranded: unlanded-work — 1 commit on neither origin\/main nor its queue ref; idle \d+m; last commit [0-9a-f]+ never pushed — /,
	);
	expect(registered()).toEqual(expect.arrayContaining([dirty, unlanded]));
	expect(fs.readFileSync(path.join(dirty, "half.txt"), "utf8")).toBe(
		"half done",
	);
	expect(fs.readdirSync(stores())).toHaveLength(1);
});

const strandedOf = (stderr: string) =>
	stderr
		.split("\n")
		.filter((l) => l.startsWith("session checkout: stranded: "));

describe("a loop-launched reap pass, --changes-only (#7438)", () => {
	it("prints a stranded tree once while only its idle age moves, leaving a manual reap printing it every run", () => {
		const dirty = cut("dirty-work");
		fs.writeFileSync(path.join(dirty, "half.txt"), "half done");

		const first = reap(HOUR, "--changes-only");
		const second = reap(HOUR, "--changes-only");
		const manual = [reap(), reap()];

		expect(first.status, first.stderr).toBe(0);
		expect(strandedOf(first.stderr)).toEqual([
			expect.stringMatching(/stranded: dirty-work — 1 uncommitted path; idle/),
		]);
		expect(second.status, second.stderr).toBe(0);
		expect(strandedOf(second.stderr)).toEqual([]);
		for (const r of manual) expect(strandedOf(r.stderr)).toHaveLength(1);
	});

	it("names a record that will not parse, prints every stranded tree again and rewrites it", () => {
		const dirty = cut("dirty-work");
		fs.writeFileSync(path.join(dirty, "half.txt"), "half done");
		const record = path.join(main, ".git", "wfc-reap-reported.json");
		fs.writeFileSync(record, "{not json");

		const r = reap(HOUR, "--changes-only");

		expect(r.status, r.stderr).toBe(0);
		expect(r.stderr).toContain(`session checkout: ${record} will not parse (`);
		expect(strandedOf(r.stderr)).toHaveLength(1);
		expect(Object.keys(JSON.parse(fs.readFileSync(record, "utf8")))).toEqual([
			dirty,
		]);
	});

	it("reprints a tree whose unlanded count changed, and clears one no longer stranded in one line", () => {
		const unlanded = cut("unlanded-work");
		const dirty = cut("dirty-work");
		commitIn(unlanded, "mine.txt", "never pushed");
		fs.writeFileSync(path.join(dirty, "half.txt"), "half done");
		expect(reap(HOUR, "--changes-only").status).toBe(0);

		commitIn(unlanded, "more.txt", "still never pushed");
		git(main, "worktree", "remove", "--force", dirty);
		const next = reap(HOUR, "--changes-only");

		expect(next.status, next.stderr).toBe(0);
		expect(strandedOf(next.stderr)).toEqual([
			expect.stringMatching(
				/stranded: unlanded-work — 2 commits on neither origin\/main nor its queue ref;/,
			),
		]);
		expect(
			next.stderr.split("\n").filter((l) => l.includes("dirty-work")),
		).toEqual(["session checkout: no longer stranded: dirty-work"]);
	});
});

it("leaves a live session's worktree and a resumable one untouched and unreported, landed or not", () => {
	const live = cut("live-session");
	const parked = cut("parked-session");
	const asking = cut("asking-session");
	fs.writeFileSync(path.join(live, "half.txt"), "in progress");
	holdProcess(live);
	recordJob("j1", parked, "stopped");
	recordJob("j2", asking, "blocked");

	const r = reap();

	expect(r.status, r.stderr).toBe(0);
	expect(r.stderr).toBe("");
	expect(registered()).toEqual(expect.arrayContaining([live, parked, asking]));
});

it("removes no worktree while a job store will not read, naming it (#4704)", () => {
	const landed = cut("landed-work");
	recordJob("j1", landed, "stopped");
	fs.chmodSync(path.join(seat, "jobs"), 0o000);

	let r: ReturnType<typeof reap>;
	try {
		r = reap();
	} finally {
		fs.chmodSync(path.join(seat, "jobs"), 0o755);
	}

	expect(r.status).toBe(1);
	expect(r.stderr).toContain(
		`session checkout: could not reap ${path.join(seat, "jobs")}: `,
	);
	expect(r.stderr).toContain("so no worktree is removed until it reads");
	expect(registered()).toContain(landed);
});

it("prunes a stale registration and removes unregistered directories, reporting one that still has a .git file", () => {
	const gone = cut("gone-dir");
	execFileSync("chmod", ["-R", "u+w", gone]);
	fs.rmSync(gone, { recursive: true });
	const stray = worktree("probe-leftover");
	fs.mkdirSync(path.join(stray, ".claude", "tmp"), { recursive: true });
	fs.writeFileSync(path.join(stray, ".claude", "tmp", "marker"), "x");
	const orphan = worktree("orphaned-checkout");
	fs.mkdirSync(orphan);
	fs.writeFileSync(path.join(orphan, ".git"), "gitdir: /nowhere\n");
	fs.writeFileSync(path.join(orphan, "unsaved.txt"), "work");
	const isolated = worktree("isolated-4242");
	fs.mkdirSync(isolated);
	fs.writeFileSync(path.join(worktrees(), "scratch.log"), "a loose file");

	const r = reap();

	expect(r.status, r.stderr).toBe(0);
	expect(r.stderr).toContain("pruned stale registration: gone-dir\n");
	expect(r.stderr).toContain("removed unregistered directory: probe-leftover");
	expect(r.stderr).toContain(
		"unregistered checkout: orphaned-checkout has a .git file but no registration, so git cannot read its uncommitted work",
	);
	expect(registered()).toEqual([main]);
	expect(fs.existsSync(stray)).toBe(false);
	expect(fs.readFileSync(path.join(orphan, "unsaved.txt"), "utf8")).toBe(
		"work",
	);
	expect(fs.existsSync(isolated)).toBe(true);
	expect(fs.existsSync(path.join(worktrees(), "scratch.log"))).toBe(true);
});

it("removes a frozen store no worktree links and a dead build's lock, staging and lock aside, keeping a linked store and a live build's", () => {
	const kept = cut("keeps-store");
	fs.writeFileSync(path.join(kept, "half.txt"), "keeps it standing");
	const linked = path.dirname(fs.realpathSync(path.join(kept, "node_modules")));
	const frozen = path.join(stores(), "0123456789abcdef");
	fs.mkdirSync(path.join(frozen, "node_modules", "pkg"), { recursive: true });
	fs.writeFileSync(path.join(frozen, "node_modules", "pkg", "index.js"), "");
	execFileSync("chmod", ["-R", "a-w", path.join(frozen, "node_modules")]);
	const building = "fedcba9876543210";
	const builder = holdProcess(tmp);
	fs.writeFileSync(
		path.join(stores(), `.build-${building}.lock`),
		`${builder}\n`,
	);
	fs.mkdirSync(path.join(stores(), `.build-${building}-${builder}`));
	fs.mkdirSync(path.join(stores(), building, "node_modules"), {
		recursive: true,
	});
	const dead = deadPid();
	fs.writeFileSync(
		path.join(stores(), ".build-aaaaaaaaaaaaaaaa.lock"),
		`${dead}\n`,
	);
	fs.mkdirSync(path.join(stores(), `.build-aaaaaaaaaaaaaaaa-${dead}`));
	const liveAside = `..build-${building}.lock.${builder}.0badc0de.tmp`;
	fs.writeFileSync(path.join(stores(), liveAside), `${builder}\n`);
	fs.writeFileSync(
		path.join(stores(), `..build-aaaaaaaaaaaaaaaa.lock.${dead}.0badc0de.tmp`),
		`${dead}\n`,
	);

	const r = reap();

	expect(r.status, r.stderr).toBe(0);
	expect(r.stderr).toContain(
		"removed unlinked dependency store: 0123456789abcdef",
	);
	expect(fs.readdirSync(stores()).sort()).toEqual(
		[
			path.basename(linked),
			building,
			`.build-${building}-${builder}`,
			`.build-${building}.lock`,
			liveAside,
		].sort(),
	);
});

it("leaves a worktree, directory or store changed within the last five minutes alone", () => {
	const fresh = cut("just-cut");
	const stray = worktree("half-made");
	fs.mkdirSync(stray);

	const r = reap(0);

	expect(r.status, r.stderr).toBe(0);
	expect(r.stderr).toBe("");
	expect(fs.existsSync(fresh)).toBe(true);
	expect(fs.existsSync(stray)).toBe(true);
	expect(fs.readdirSync(stores())).toHaveLength(1);
});

it("leaves a locked worktree alone", () => {
	const locked = cut("locked-agent");
	git(main, "worktree", "lock", "--reason", "claude agent", locked);

	const r = reap();

	expect(r.status, r.stderr).toBe(0);
	expect(r.stderr).toBe("");
	expect(registered()).toContain(locked);
});

it("leaves the queue lander's landed, clean worktree alone (#4421)", () => {
	const lander = worktree("lander");
	git(main, "worktree", "add", "-q", "--detach", lander, "HEAD");

	const r = reap();

	expect(r.status, r.stderr).toBe(0);
	expect(r.stderr).toBe("");
	expect(registered()).toContain(lander);
});

it("leaves a worktree its cutting session holds while that session lives, then removes it (#4496)", () => {
	const dispatched = cut("dispatched", "cutter");
	const pid = holdProcess(tmp);
	const sb = { home: seat, repo: tmp };
	fs.mkdirSync(path.join(seat, "sessions"));
	registerSession(sb, "cutter", pid);

	const kept = reap();

	expect(kept.status, kept.stderr).toBe(0);
	expect(kept.stderr).toBe("");
	expect(registered()).toContain(dispatched);

	registerSession(sb, "cutter", pid, { procStart: "999999999" });
	const ended = reap();

	expect(ended.status, ended.stderr).toBe(0);
	expect(registered()).not.toContain(dispatched);
});

it("holds a worktree through its cutting process once that process trades its session id away (#4496)", () => {
	const pid = holdProcess(tmp);
	const sb = { home: seat, repo: tmp };
	fs.mkdirSync(path.join(seat, "sessions"));
	registerSession(sb, "cutter", pid);
	const dispatched = cut("dispatched", "cutter");
	registerSession(sb, "after-clear", pid);

	const r = reap();

	expect(r.status, r.stderr).toBe(0);
	expect(registered()).toContain(dispatched);
});

it("leaves a held worktree standing where the session registry cannot be read (#4496)", () => {
	const dispatched = cut("dispatched", "cutter");
	fs.writeFileSync(path.join(seat, "sessions"), "not a directory\n");

	const r = reap();

	expect(r.status, r.stderr).toBe(0);
	expect(registered()).toContain(dispatched);
});

it("names a holder record that names no session as unreapable, leaving its tree (#4496)", () => {
	const dispatched = cut("dispatched", "cutter");
	fs.writeFileSync(
		path.join(
			git(dispatched, "rev-parse", "--absolute-git-dir"),
			"wfc-holder.json",
		),
		"{}\n",
	);

	const r = reap();

	expect(r.status).toBe(1);
	expect(r.stderr).toContain("names no holder session");
	expect(registered()).toContain(dispatched);
});

it("turns away a pass while another holds the reap lock", () => {
	const landed = cut("landed-work");
	const holder = holdProcess(tmp, "session-checkout.js");
	fs.writeFileSync(path.join(main, ".git", "wfc-reap.pid"), `${holder}\n`);

	const r = reap();

	expect(r.status, r.stderr).toBe(0);
	expect(r.stderr).toBe(
		`session checkout: a reap pass is running already (pid ${holder})\n`,
	);
	expect(fs.existsSync(landed)).toBe(true);
});

it("exits 1 naming what it could not remove, and says where a failed fetch leaves origin/main", () => {
	const stuck = worktree("stuck-leftover");
	fs.mkdirSync(stuck, { recursive: true });
	git(main, "remote", "set-url", "origin", path.join(tmp, "gone.git"));
	fs.chmodSync(worktrees(), 0o555);

	const r = reap();
	fs.chmodSync(worktrees(), 0o755);

	expect(r.status).toBe(1);
	expect(r.stderr).toContain(
		"session checkout: fetching main and the queue refs failed, so origin/main may be stale and read more work as unlanded: ",
	);
	expect(r.stderr).toContain(`session checkout: could not reap ${stuck}: `);
	expect(r.stderr).toContain(
		"session checkout: failed: 1 item could not be reaped, named above — clear what each names; the next pass tries again",
	);
	expect(fs.existsSync(stuck)).toBe(true);
});

it("names a stranded worktree's orphaned-edit issue in place of its ways out (#4439)", () => {
	const dirty = cut("filed-work");
	fs.writeFileSync(path.join(dirty, "half.txt"), "half done");
	const filed = path.join(
		git(main, "rev-parse", "--path-format=absolute", "--git-common-dir"),
		FILED_DIR,
	);
	fs.mkdirSync(filed, { recursive: true });
	const label = worktreeLabel(main, fs.realpathSync(dirty));
	fs.writeFileSync(
		path.join(filed, markerName({ worktree: label, state: "s" })),
		JSON.stringify({
			ref: "https://github.com/o/r/issues/9",
			at: 1,
			dirt: readWorktreeEdits(dirty),
		}),
	);

	const r = reap();

	expect(r.status, r.stderr).toBe(0);
	expect(r.stderr).toMatch(
		/stranded: filed-work — 1 uncommitted path; .* — its orphaned-edit issue https:\/\/github\.com\/o\/r\/issues\/9 carries the decision/,
	);
	expect(r.stderr).not.toContain("git worktree remove --force");

	fs.writeFileSync(path.join(dirty, "half.txt"), "changed since");
	expect(reap().stderr).toContain("its session is gone: land it with");
});

it("reads a stranded worktree's idle time from its own last write, never from the reaper's status read", () => {
	const dirty = cut("old-work");
	const hoursAgo = (h: number) => new Date(Date.now() - h * HOUR);
	fs.writeFileSync(path.join(dirty, "half.txt"), "half done");
	git(dirty, "add", "half.txt");
	const index = path.join(
		git(dirty, "rev-parse", "--absolute-git-dir"),
		"index",
	);
	fs.utimesSync(index, hoursAgo(5), hoursAgo(5));
	fs.writeFileSync(path.join(dirty, "half.txt"), "more");
	fs.utimesSync(path.join(dirty, "half.txt"), hoursAgo(5), hoursAgo(5));
	execFileSync(
		"git",
		[
			"-c",
			"user.email=t@t",
			"-c",
			"user.name=t",
			"commit",
			"--allow-empty",
			"-qm",
			"five hours old",
		],
		{
			cwd: dirty,
			env: { ...process.env, GIT_COMMITTER_DATE: hoursAgo(5).toISOString() },
		},
	);
	fs.utimesSync(index, hoursAgo(5), hoursAgo(5));

	const r = reap();

	expect(r.stderr).toContain("idle 6h; last commit ");
});

it("removes a landed worktree whose store link an adopter's directory-only ignore shows untracked, leaving the store", () => {
	const landed = cut("adopter-work");
	const store = path.dirname(
		fs.realpathSync(path.join(landed, "node_modules")),
	);
	fs.writeFileSync(
		path.join(main, ".gitignore"),
		"node_modules/\n.claude/worktrees/\n",
	);
	commitIn(main, ".gitignore", "directory-only ignore");
	git(main, "push", "-q", "origin", "HEAD:main");
	git(landed, "fetch", "-q", "origin");
	git(landed, "checkout", "-q", "--detach", "origin/main");
	const keeper = cut("keeps-the-store");
	fs.writeFileSync(path.join(keeper, "half.txt"), "keeps it standing");

	const r = reap();

	expect(r.stderr).toContain("removed landed worktree: adopter-work");
	expect(fs.existsSync(landed)).toBe(false);
	expect(fs.existsSync(path.join(store, "node_modules", "lock"))).toBe(true);
});

it("leaves an unregistered directory a live process works in", () => {
	const busy = worktree("probe-in-use");
	fs.mkdirSync(busy, { recursive: true });
	holdProcess(busy);

	const r = reap();

	expect(r.status, r.stderr).toBe(0);
	expect(fs.existsSync(busy)).toBe(true);
});

it("keeps a landed, clean worktree whose job finished under 3 days ago, and records one finished 3 days ago before removing it (#4368)", () => {
	const recent = cut("recent-finish");
	const undated = cut("undated-finish");
	const old = cut("old-finish");
	const oldHead = git(old, "rev-parse", "HEAD");
	recordJob("j1", recent, "done", Date.now());
	recordJob("j3", undated, "done");
	recordJob("j2", path.join(old, "sub"), "failed", Date.now() - 2 * HOUR);

	const r = reap(3 * DAY - HOUR);

	expect(r.status, r.stderr).toBe(0);
	expect(r.stderr).toContain("removed landed worktree: old-finish");
	expect(registered()).toEqual(expect.arrayContaining([recent, undated]));
	expect(registered()).toHaveLength(3);
	const lines = fs
		.readFileSync(path.resolve(main, reapedRecord()), "utf8")
		.trim()
		.split("\n")
		.map((l) => JSON.parse(l));
	expect(lines).toEqual([
		{
			job: "j2",
			seat,
			path: old,
			head: oldHead,
			at: expect.any(String),
		},
	]);
});

it("under 15% free disk, removes an ended job's landed tree inside its 3-day keep, keeps a running job's, and clears the shared compile cache (#7836)", () => {
	const ended = cut("ended-recently");
	const running = cut("still-running");
	recordJob("j1", ended, "done", Date.now());
	recordJob("j2", running, "running", Date.now());
	const shared = path.join(tmp, "xdg-cache", "node-compile-cache");
	fs.mkdirSync(shared, { recursive: true });
	fs.writeFileSync(path.join(shared, "entry"), "x");

	vi.setSystemTime(Date.now() + HOUR);
	let r: ReturnType<typeof run>;
	try {
		r = run(["reap"], { WFC_DISK_FREE: `${29 * GB}/${200 * GB}` });
	} finally {
		vi.useRealTimers();
		vi.useFakeTimers({ toFake: ["Date"] });
	}

	expect(r.status, r.stderr).toBe(0);
	expect(r.stderr).toContain("removed landed worktree: ended-recently");
	expect(r.stderr).toMatch(
		/disk low: 29\.0 GB free .* under its 30\.0 GB floor/,
	);
	expect(registered()).toEqual([main, running]);
	expect(fs.existsSync(shared)).toBe(false);
});

it("drops the compile cache of a tree it keeps for an ended job, and leaves a running job's (#7836)", () => {
	const ended = cut("ended-kept");
	const running = cut("running-kept");
	recordJob("j1", ended, "done", Date.now());
	recordJob("j2", running, "running", Date.now());
	const cacheOf = (dir: string) =>
		path.join(
			git(dir, "rev-parse", "--absolute-git-dir"),
			"node-compile-cache",
		);
	for (const dir of [ended, running]) {
		fs.mkdirSync(cacheOf(dir), { recursive: true });
		fs.writeFileSync(path.join(cacheOf(dir), "entry"), "x");
	}

	const r = reap();

	expect(r.status, r.stderr).toBe(0);
	expect(registered()).toEqual(expect.arrayContaining([ended, running]));
	expect(fs.existsSync(cacheOf(ended))).toBe(false);
	expect(fs.existsSync(cacheOf(running))).toBe(true);
	expect(r.stderr).not.toContain("disk low");
});

it("names an unreadable disk and keeps ended jobs' trees for their 3-day hold (#7836)", () => {
	const ended = cut("ended-unread-disk");
	recordJob("j1", ended, "done", Date.now());

	const r = run(["reap"], { WFC_DISK_FREE: "unreadable" });

	expect(r.stderr).toMatch(
		/could not reap disk unreadable: .+: WFC_DISK_FREE is unreadable/,
	);
	expect(registered()).toEqual(expect.arrayContaining([ended]));
});

it("sweeps a shared compile cache a killed pass left half-removed (#7836)", () => {
	cut("any-tree");
	const parent = path.join(tmp, "xdg-cache");
	const leftover = path.join(parent, "node-compile-cache.reaping-999999");
	fs.mkdirSync(leftover, { recursive: true });
	fs.writeFileSync(path.join(leftover, "entry"), "x");

	const r = reap();

	expect(r.status, r.stderr).toBe(0);
	expect(fs.existsSync(leftover)).toBe(false);
});

it("names a shared compile cache it cannot move aside under disk pressure (#7836)", () => {
	cut("any-tree");
	const parent = path.join(tmp, "xdg-cache");
	const shared = path.join(parent, "node-compile-cache");
	fs.mkdirSync(shared, { recursive: true });
	fs.chmodSync(parent, 0o555);
	let r: ReturnType<typeof run>;
	try {
		r = run(["reap"], { WFC_DISK_FREE: `${29 * GB}/${200 * GB}` });
	} finally {
		fs.chmodSync(parent, 0o755);
	}

	expect(r.stderr).toContain(`could not reap ${shared}: EACCES`);
	expect(fs.existsSync(shared)).toBe(true);
});

it("removes a landed tree no job names with no record line, and leaves a tree standing where its record cannot be written", () => {
	const unnamed = cut("no-job");
	const named = cut("named-job");
	recordJob("j1", named, "done", Date.now() - 4 * DAY);
	const record = path.resolve(main, reapedRecord());
	fs.mkdirSync(record);

	const r = reap(4 * DAY);

	expect(r.status).toBe(1);
	expect(r.stderr).toContain("removed landed worktree: no-job");
	expect(r.stderr).toContain(`could not reap ${named}`);
	expect(registered()).toEqual([main, named]);
	fs.rmdirSync(record);
	expect(fs.existsSync(unnamed)).toBe(false);
});

const ticketStates = () => path.join(tmp, "ticket-states");
const setTicket = (n: number, state = "CLOSED") =>
	fs.appendFileSync(ticketStates(), `${n} ${state}\n`);
const reapWithTracker = (ahead: number, ...flags: string[]) => {
	const ghStub = path.join(tmp, "gh");
	fs.writeFileSync(
		ghStub,
		`#!/bin/sh\n[ "$1 $2" = "issue view" ] || exit 1\nawk -v n="$3" '$1 == n { print $2 }' ${ticketStates()}\n`,
	);
	fs.chmodSync(ghStub, 0o755);
	fs.mkdirSync(path.join(main, ".claude"), { recursive: true });
	fs.writeFileSync(
		path.join(main, ".claude", "workflow-core.json"),
		JSON.stringify({ tracker: "o/r" }),
	);
	vi.setSystemTime(Date.now() + ahead);
	try {
		return run(["reap", ...flags], { WFC_GH: ghStub });
	} finally {
		vi.useRealTimers();
		vi.useFakeTimers({ toFake: ["Date"] });
	}
};
const commonDir = () =>
	git(main, "rev-parse", "--path-format=absolute", "--git-common-dir");

describe("stranded trees past the keep window (#7478)", () => {
	beforeEach(() => fs.writeFileSync(ticketStates(), ""));

	it("archives a dirty tree whose ticket closed, leaving a ref and archive that restore it", () => {
		const dirty = cut("implement-11-a");
		const head = git(dirty, "rev-parse", "HEAD");
		fs.writeFileSync(path.join(dirty, "package.json"), '{"edited":1}\n');
		fs.mkdirSync(path.join(dirty, "new"));
		fs.writeFileSync(path.join(dirty, "new", "half.txt"), "half done");
		setTicket(11);

		const r = reapWithTracker(4 * DAY);

		expect(r.status, r.stderr).toBe(0);
		expect(r.stderr).toMatch(
			/archived stranded worktree: implement-11-a — idle \d+d, .*HEAD kept at refs\/stranded\/implement-11-a\. Restore with `git worktree add \S+ refs\/stranded\/implement-11-a && git -C \S+ apply \S+changes\.patch && tar -xf \S+untracked\.tar -C \S+`/,
		);
		expect(registered()).toEqual([main]);
		expect(fs.existsSync(dirty)).toBe(false);
		expect(git(main, "rev-parse", "refs/stranded/implement-11-a")).toBe(head);

		const archive = path.join(commonDir(), "wfc-stranded", "implement-11-a");
		const [row] = fs
			.readFileSync(
				path.join(commonDir(), "wfc-stranded-worktrees.jsonl"),
				"utf8",
			)
			.trim()
			.split("\n")
			.map((l) => JSON.parse(l));
		expect(row).toMatchObject({
			path: dirty,
			ref: "refs/stranded/implement-11-a",
			head,
			patch: path.join(archive, "changes.patch"),
			untracked: path.join(archive, "untracked.tar"),
		});

		const restored = path.join(tmp, "restored");
		git(main, "worktree", "add", "-q", "--detach", restored, row.ref);
		git(restored, "apply", row.patch);
		execFileSync("tar", ["-xf", row.untracked, "-C", restored]);
		expect(fs.readFileSync(path.join(restored, "package.json"), "utf8")).toBe(
			'{"edited":1}\n',
		);
		expect(
			fs.readFileSync(path.join(restored, "new", "half.txt"), "utf8"),
		).toBe("half done");
	});

	it("archives an unlanded tree whose ticket closed with its commits on the ref and no changes saved", () => {
		const unlanded = cut("implement-12-b");
		commitIn(unlanded, "mine.txt", "never pushed");
		const head = git(unlanded, "rev-parse", "HEAD");
		setTicket(12);

		const r = reapWithTracker(4 * DAY);

		expect(r.status, r.stderr).toBe(0);
		expect(r.stderr).toContain(
			`Restore with \`git worktree add ${unlanded} refs/stranded/implement-12-b\``,
		);
		expect(registered()).toEqual([main]);
		expect(git(main, "rev-parse", "refs/stranded/implement-12-b")).toBe(head);
		expect(
			fs.readdirSync(path.join(commonDir(), "wfc-stranded", "implement-12-b")),
		).toEqual([]);
	});

	it("keeps a stranded tree whose ticket is open, or whose ticket will not read", () => {
		const open = cut("implement-13-c");
		const unread = cut("implement-14-d");
		fs.writeFileSync(path.join(open, "half.txt"), "half done");
		fs.writeFileSync(path.join(unread, "half.txt"), "half done");
		setTicket(13, "OPEN");

		const r = reapWithTracker(4 * DAY);

		expect(r.status, r.stderr).toBe(0);
		expect(r.stderr).toContain("stranded: implement-13-c");
		expect(r.stderr).toMatch(
			/stranded: implement-14-d — .* its ticket would not read \(#14 read as ""\), so it is kept: land it with/,
		);
		expect(r.stderr).not.toContain("archived");
		expect(registered()).toEqual(expect.arrayContaining([open, unread]));
	});

	it("reprints under --changes-only a kept tree once its ticket reads (#7438)", () => {
		const tree = cut("implement-14-d");
		fs.writeFileSync(path.join(tree, "half.txt"), "half done");
		const unread = reapWithTracker(4 * DAY, "--changes-only");
		setTicket(14, "OPEN");
		const read = reapWithTracker(4 * DAY, "--changes-only");

		expect(unread.status, unread.stderr).toBe(0);
		expect(strandedOf(unread.stderr)).toEqual([
			expect.stringMatching(/its ticket would not read/),
		]);
		expect(read.status, read.stderr).toBe(0);
		expect(strandedOf(read.stderr)).toEqual([
			expect.stringMatching(/its session is gone/),
		]);
	});

	it("names a reported tree once when it is archived under --changes-only (#7438)", () => {
		const tree = cut("implement-16-f");
		fs.writeFileSync(path.join(tree, "half.txt"), "half done");
		setTicket(16, "OPEN");
		expect(reapWithTracker(4 * DAY, "--changes-only").status).toBe(0);

		fs.writeFileSync(ticketStates(), "16 CLOSED\n");
		const r = reapWithTracker(4 * DAY, "--changes-only");

		expect(r.status, r.stderr).toBe(0);
		expect(
			r.stderr.split("\n").filter((l) => l.includes("implement-16-f")),
		).toEqual([
			expect.stringMatching(/^session checkout: archived stranded worktree: /),
		]);
	});

	it("keeps a stranded tree idle under 3 days though its ticket closed", () => {
		const young = cut("implement-15-e");
		fs.writeFileSync(path.join(young, "half.txt"), "half done");
		setTicket(15);

		const r = reapWithTracker(2 * DAY);

		expect(r.status, r.stderr).toBe(0);
		expect(r.stderr).toContain("stranded: implement-15-e");
		expect(registered()).toContain(young);
	});
});

describe("reopen", () => {
	let claudeStub: string;
	let attachLog: string;

	beforeEach(() => {
		claudeStub = path.join(tmp, "claude");
		attachLog = path.join(tmp, "attach.log");
		fs.writeFileSync(
			claudeStub,
			`#!/bin/sh\necho "$CLAUDE_CONFIG_DIR $*" >> ${attachLog}\nexit 3\n`,
		);
		fs.chmodSync(claudeStub, 0o755);
	});

	const reopen = (id: string) =>
		run(["reopen", id], { WFC_CLAUDE_BIN: claudeStub });
	const attached = () => fs.readFileSync(attachLog, "utf8").trim();

	it("rebuilds a removed worktree at its recorded sha with its store linked, then attaches the job on its seat", () => {
		const tree = cut("reopen-me");
		commitIn(tree, "done.txt", "landed work");
		git(tree, "push", "-q", "origin", "HEAD:refs/heads/queue/reopen-me");
		const head = git(tree, "rev-parse", "HEAD");
		recordJob("abc123", tree, "done", Date.now() - 4 * DAY);
		expect(reap().status).toBe(0);
		expect(fs.existsSync(tree)).toBe(false);
		const later = cut("later-work");
		commitIn(later, "later.txt", "after the reap");
		git(later, "push", "-q", "origin", "HEAD:main");

		const r = reopen("abc123");

		expect(r.status, r.stderr).toBe(3);
		expect(r.stderr).toContain(`rebuilt ${tree} at its recorded sha`);
		expect(git(tree, "rev-parse", "HEAD")).toBe(head);
		expect(fs.readFileSync(path.join(tree, "done.txt"), "utf8")).toBe(
			"landed work",
		);
		expect(fs.lstatSync(path.join(tree, "node_modules")).isSymbolicLink()).toBe(
			true,
		);
		expect(attached()).toBe(`${seat} attach abc123`);
	});

	it("only attaches where the worktree still stands", () => {
		const tree = cut("still-here");
		recordJob("def456", tree, "done", Date.now());

		const r = reopen("def456");

		expect(r.status, r.stderr).toBe(3);
		expect(r.stderr).toContain(`${tree} is still there`);
		expect(attached()).toBe(`${seat} attach def456`);
	});

	it('passes on a killed attach\'s ending as 128+n, beside "only attaches where the worktree still stands" (#7383)', () => {
		const tree = cut("killed-attach");
		recordJob("kil137", tree, "done", Date.now());
		fs.writeFileSync(claudeStub, "#!/bin/sh\nkill -9 $$\n");

		const r = reopen("kil137");

		expect(r.status).toBe(137);
		expect(r.stderr).toContain(`${tree} is still there`);
	});

	it("refuses to attach a job whose worktree's own canary line cannot start, naming the line and its restore (#4752)", () => {
		git(main, "add", ...seedCanary(main));
		commitIn(main, "canary.txt", "canary");
		git(main, "push", "-q", "origin", "HEAD:main");
		const tree = cut("broke-its-canary");
		editSettings(tree, breakCanaryPath);
		recordJob("bad999", tree, "done", Date.now());

		const r = reopen("bad999");

		expect(r.status).toBe(1);
		expect(r.stderr).toContain("self-plugin-canray.sh");
		expect(r.stderr).toContain(
			`\`git -C ${tree} checkout origin/main -- .claude/settings.json\``,
		);
		expect(fs.existsSync(attachLog)).toBe(false);
	});

	const archiveDirty = (id: string, name: string, ticket: number) => {
		const tree = cut(name);
		const head = git(tree, "rev-parse", "HEAD");
		fs.writeFileSync(path.join(tree, "package.json"), '{"edited":1}\n');
		fs.mkdirSync(path.join(tree, "new"));
		fs.writeFileSync(path.join(tree, "new", "half.txt"), "half done");
		recordJob(id, tree, "done", Date.now());
		setTicket(ticket);
		const r = reapWithTracker(4 * DAY);
		expect(r.stderr).toContain(`archived stranded worktree: ${name}`);
		expect(fs.existsSync(tree)).toBe(false);
		return {
			tree,
			head,
			archive: path.join(commonDir(), "wfc-stranded", name),
		};
	};

	it("rebuilds a tree the reaper archived dirty with its saved changes and untracked files, then attaches (#7622)", () => {
		const { tree, head } = archiveDirty("dty622", "implement-21-a", 21);

		const r = reopen("dty622");

		expect(r.status, r.stderr).toBe(3);
		expect(r.stderr).toContain(
			`rebuilt ${tree} at its recorded sha, with the uncommitted changes the reaper archived`,
		);
		expect(git(tree, "rev-parse", "HEAD")).toBe(head);
		expect(fs.readFileSync(path.join(tree, "package.json"), "utf8")).toBe(
			'{"edited":1}\n',
		);
		expect(fs.readFileSync(path.join(tree, "new", "half.txt"), "utf8")).toBe(
			"half done",
		);
		expect(attached()).toBe(`${seat} attach dty622`);
	});

	it("names the restore left to do when an archived tree's saved changes will not go back, attaching nothing (#7622)", () => {
		const { tree, archive } = archiveDirty("brk622", "implement-22-b", 22);
		const tarball = path.join(archive, "untracked.tar");
		fs.writeFileSync(tarball, "not a tar");

		const r = reopen("brk622");

		expect(r.status).toBe(1);
		expect(r.stderr).toContain(
			`rebuilt ${tree}, but the uncommitted changes the reaper archived would not go back (tar:`,
		);
		expect(r.stderr).toContain(
			`restore them with \`tar -xf ${tarball} -C ${tree}\`, then reopen again to attach`,
		);
		expect(fs.readFileSync(path.join(tree, "package.json"), "utf8")).toBe(
			'{"edited":1}\n',
		);
		expect(fs.existsSync(attachLog)).toBe(false);
	});

	it("names both restore steps when an archived tree's patch will not apply, attaching nothing (#7622)", () => {
		const { tree, archive } = archiveDirty("pat622", "implement-23-c", 23);
		const patch = path.join(archive, "changes.patch");
		fs.writeFileSync(patch, "not a patch\n");

		const r = reopen("pat622");

		expect(r.status).toBe(1);
		expect(r.stderr).toContain(
			`restore them with \`git -C ${tree} apply ${patch} && tar -xf ${path.join(archive, "untracked.tar")} -C ${tree}\`, then reopen again to attach`,
		);
		expect(fs.existsSync(path.join(tree, "new", "half.txt"))).toBe(false);
		expect(fs.existsSync(attachLog)).toBe(false);
	});

	it("refuses a job whose directory is gone with no record to rebuild it from, attaching nothing", () => {
		recordJob("gone77", worktree("never-recorded"), "done");

		const r = reopen("gone77");

		expect(r.status).toBe(1);
		expect(r.stderr).toContain(
			`job gone77's directory ${worktree("never-recorded")} is gone and the reaper recorded no sha for it, so nothing can rebuild it`,
		);
		expect(fs.existsSync(attachLog)).toBe(false);
	});

	it("refuses a job no seat holds and no record names, attaching nothing", () => {
		const r = reopen("nope99");

		expect(r.status).toBe(1);
		expect(r.stderr).toContain(
			"no seat holds job nope99 and the reaper recorded no worktree for it — check the id against `claude agents`",
		);
		expect(fs.existsSync(attachLog)).toBe(false);
	});
});
