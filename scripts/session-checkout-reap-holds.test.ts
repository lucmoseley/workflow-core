// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { registerSession } from "./lib/arbiter-testkit.js";
import {
	cut,
	git,
	holdProcess,
	main,
	reap,
	reapPerCase,
	registered,
	seat,
	stores,
	tmp,
	worktree,
	worktrees,
} from "./lib/session-checkout-reap-testkit.ts";

reapPerCase();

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
