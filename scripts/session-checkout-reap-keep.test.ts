// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { expect, it, vi } from "vitest";
import {
	commitIn,
	cut,
	DAY,
	GB,
	git,
	HOUR,
	holdProcess,
	main,
	reap,
	reapedRecord,
	reapPerCase,
	recordJob,
	registered,
	run,
	seat,
	tmp,
	worktree,
} from "./lib/session-checkout-reap-testkit.ts";

reapPerCase();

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
