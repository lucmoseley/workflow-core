// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { deadPid } from "./lib/dead-pid-testkit.ts";
import {
	commitIn,
	cut,
	DAY,
	git,
	holdProcess,
	main,
	reap,
	reapPerCase,
	recordJob,
	registered,
	seat,
	stores,
	tmp,
	worktree,
	worktrees,
} from "./lib/session-checkout-reap-testkit.ts";

reapPerCase();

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
