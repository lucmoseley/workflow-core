// @vitest-environment node
import path from "node:path";
import { expect, it } from "vitest";
import {
	checkoutPerCase,
	checkoutRe,
	commitIn,
	git,
	gitAsSession,
	installRealHooks,
	landOnOrigin,
	main,
	readStoreLock,
	run,
	storeOf,
	worktree,
} from "./lib/session-checkout-testkit.ts";

// code-edges loads: keep-hook-shims.js
// code-edges loads: ../.husky/post-checkout
// code-edges loads: ../.husky/post-commit
// code-edges loads: ../.husky/post-merge
checkoutPerCase();

it("re-points a landed worktree at the store for the lockfile its merge brought in, and a checkout back at the old one's (#4702)", () => {
	installRealHooks(".husky/post-commit", ".husky/post-checkout");
	expect(run(main, "cut", "one").status).toBe(0);
	const dir = worktree("one");
	const mine = commitIn(dir, { "mine.txt": "m" }, "mine");
	landOnOrigin({ "package-lock.json": "lock-2\n" });
	expect(run(main, "warm").status).toBe(0);

	const landed = run(dir, "land");

	expect(landed.status, landed.stderr).toBe(0);
	expect(readStoreLock("one")).toBe("lock-2\n");
	expect(landed.stderr).toContain(
		`session checkout: ${dir}'s lockfile changed, so it now uses ${path.dirname(storeOf("one"))}\n`,
	);

	const back = gitAsSession(dir, "checkout", "-q", "--detach", mine);

	expect(back.status, back.stderr).toBe(0);
	expect(readStoreLock("one")).toBe("lock-1\n");
	expect(back.stderr).toContain("lockfile changed, so it now uses");
	const again = run(dir, "relink");
	expect(again.status, again.stderr).toBe(0);
	expect(again.stderr).toBe("");
});

it("names the attach route where a merge brings in a lockfile no store stands for, leaving the old link, which attach then replaces (#4702)", () => {
	installRealHooks(".husky/post-merge");
	expect(run(main, "cut", "one").status).toBe(0);
	const dir = worktree("one");
	landOnOrigin({ "package-lock.json": "lock-2\n" });
	git(dir, "fetch", "-q", "origin");

	const merged = gitAsSession(dir, "merge", "--no-edit", "origin/main");

	const refusal = new RegExp(
		`lockfile changed, and no dependency store stands for it yet \\([0-9a-f]{16}\\), so its node_modules still links the store built for the old one \\([0-9a-f]{16}\\) — run \`node ${checkoutRe()} attach\` to build that store, up to 15 min`,
	);
	expect(merged.status, merged.stderr).toBe(0);
	expect(merged.stderr).toMatch(refusal);
	expect(readStoreLock("one")).toBe("lock-1\n");
	const relinked = run(dir, "relink");
	expect(relinked.status).toBe(1);
	expect(relinked.stderr).toMatch(refusal);

	expect(run(dir, "attach").status).toBe(0);
	expect(readStoreLock("one")).toBe("lock-2\n");
});

it("leaves a rebased worktree on the store for the lockfile its own replayed commit carries (#4702)", () => {
	installRealHooks(".husky/post-checkout", ".husky/post-commit");
	expect(run(main, "cut", "one").status).toBe(0);
	const dir = worktree("one");
	commitIn(dir, { "package-lock.json": "lock-3\n" }, "mine");
	expect(run(dir, "attach").status).toBe(0);
	landOnOrigin({ "theirs.txt": "t" });
	git(dir, "fetch", "-q", "origin");

	const rebased = gitAsSession(dir, "rebase", "-q", "origin/main");

	expect(rebased.status, rebased.stderr).toBe(0);
	expect(readStoreLock("one")).toBe("lock-3\n");
});
