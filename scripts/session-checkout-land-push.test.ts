// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { readProjectRuns } from "./lib/commit-runs-testkit.ts";
import { runInProcess } from "./lib/run-in-process.js";
import {
	buildEnv,
	checkoutPerCase,
	commitIn,
	git,
	installHooks,
	landOnOrigin,
	main,
	markers,
	queueTip,
	run,
	SCRIPT,
	tmp,
	worktree,
} from "./lib/session-checkout-testkit.ts";
import { shellQuote } from "./lib/sh-quote.mts";

checkoutPerCase();

it("writes one land row per land: pushed with its merge, range run and the hooks git timed, even under a parent trace2 session, a no-op, and a push refused (#8054, #8106, #8155)", () => {
	expect(run(main, "cut", "one").status).toBe(0);
	const dir = worktree("one");
	commitIn(dir, { "mine.txt": "m" }, "mine");
	landOnOrigin({ "theirs.txt": "t" });
	const routes = path.join(tmp, "hook-routes");
	installHooks({
		"pre-commit": `echo "$WFC_HOOK_ROUTE" >> ${shellQuote(routes)}`,
		"pre-push": "true",
	});

	expect(
		runInProcess(SCRIPT, ["land"], {
			cwd: dir,
			env: { ...buildEnv(), GIT_TRACE2_PARENT_SID: "outer-land" },
		}).status,
	).toBe(0);
	expect(fs.readFileSync(routes, "utf8")).toBe("land-merge\nrange-run\n");
	const landed = git(dir, "rev-parse", "HEAD");
	const mainAt = git(dir, "rev-parse", "HEAD^2");
	expect(run(dir, "land").status).toBe(0);
	git(dir, "reset", "-q", "--hard", "HEAD~1");
	commitIn(dir, { "redone.txt": "r" }, "redone");
	expect(run(dir, "land").status).toBe(1);

	const rows = readProjectRuns(path.join(tmp, "config")).filter(
		(r): r is Extract<typeof r, { kind: "land" }> => r.kind === "land",
	);
	expect(rows.map((r) => [r.outcome, r.merged, r.conflict])).toEqual([
		["pushed", true, false],
		["noop", false, false],
		["refused:push", true, false],
	]);
	const [pushed, noop] = rows;
	for (const field of [
		"fetch_ms",
		"merge_ms",
		"merge_hook_ms",
		"range_ms",
		"push_ms",
		"pre_push_ms",
	] as const)
		expect(typeof pushed?.[field], field).toBe("number");
	expect(pushed).toMatchObject({
		range_outcome: "passed",
		range_skipped: false,
		range_base: mainAt,
		range_head: landed,
	});
	expect(noop).toMatchObject({
		merge_ms: null,
		push_ms: null,
		pre_push_ms: null,
		range_outcome: null,
		range_skipped: true,
		worktree: dir,
	});
});

it("retries a push GitHub refused on its own internal fault, never calling it a finding, and lands (#4497)", () => {
	const tries = path.join(tmp, "push-tries");
	installHooks({
		"pre-push": `echo x >> ${shellQuote(tries)}; [ "$(wc -l < ${shellQuote(tries)})" -gt 1 ] && exit 0; echo ' ! [remote rejected] HEAD -> queue/one (fatal error in commit_refs_rules)' >&2; exit 1`,
	});
	expect(run(main, "cut", "one").status).toBe(0);
	const dir = worktree("one");
	const mine = commitIn(dir, { "mine.txt": "m" }, "mine");

	const r = runInProcess(SCRIPT, ["land"], {
		cwd: dir,
		env: { ...buildEnv(), WFC_REMOTE_BACKOFF_MS: "1" },
	});

	expect(r.status).toBe(0);
	expect(r.stderr).toContain("met a remote fault, retrying in");
	expect(r.stderr).not.toContain("fix the finding");
	expect(queueTip()).toBe(mine);
});

it("reports a push GitHub faulted on every try as a fault to land again later, never a finding (#4497)", () => {
	const tries = path.join(tmp, "push-tries");
	installHooks({
		"pre-push": `echo x >> ${shellQuote(tries)}; echo ' ! [remote rejected] HEAD -> queue/one (fatal error in commit_refs_rules)' >&2; exit 1`,
	});
	expect(run(main, "cut", "one").status).toBe(0);
	const dir = worktree("one");
	commitIn(dir, { "mine.txt": "m" }, "mine");

	const r = runInProcess(SCRIPT, ["land"], {
		cwd: dir,
		env: { ...buildEnv(), WFC_REMOTE_BACKOFF_MS: "1" },
	});

	expect(r.status).toBe(1);
	expect(
		fs.readFileSync(tries, "utf8").split("\n").filter(Boolean),
	).toHaveLength(5);
	expect(r.stderr).toContain(
		"the push to queue/one met a remote fault on all 5 tries, its output above — nothing in the worktree causes it, so land again later",
	);
	expect(r.stderr).not.toContain("fix the finding");
	expect(queueTip()).toBe("");
});

it("reports a push a hook refused quoting a network fault as a finding, trying it once (#4497)", () => {
	const tries = path.join(tmp, "push-tries");
	installHooks({
		"pre-push": `echo x >> ${shellQuote(tries)}; echo 'test said: Connection reset' >&2; exit 1`,
	});
	expect(run(main, "cut", "one").status).toBe(0);
	const dir = worktree("one");
	commitIn(dir, { "mine.txt": "m" }, "mine");

	const r = run(dir, "land");

	expect(r.status).toBe(1);
	expect(
		fs.readFileSync(tries, "utf8").split("\n").filter(Boolean),
	).toHaveLength(1);
	expect(r.stderr).toContain("fix the finding, then land again");
});

it("reports a push a hook refused as a finding to fix, not a race", () => {
	installHooks({ "pre-push": "echo push gate says no >&2; exit 1" });
	expect(run(main, "cut", "one").status).toBe(0);
	const dir = worktree("one");
	commitIn(dir, { "mine.txt": "m" }, "mine");
	const r = run(dir, "land");

	expect(r.status).toBe(1);
	expect(r.stderr).toContain("push gate says no");
	expect(r.stderr).toContain(
		"the push to queue/one was refused, its output above — fix the finding, then land again",
	);
	expect(queueTip()).toBe("");
});

it("reports a queue push as pushed where the lander will not start, naming the start to run", () => {
	fs.rmSync(path.join(markers(), ".lander.log"), { force: true });
	fs.mkdirSync(path.join(markers(), ".lander.log"));
	expect(run(main, "cut", "one").status).toBe(0);
	const dir = worktree("one");
	const mine = commitIn(dir, { "mine.txt": "m" }, "mine");

	const r = run(dir, "land");

	expect(r.status, r.stderr).toBe(0);
	expect(queueTip()).toBe(mine);
	expect(r.stderr).toContain(`pushed ${mine} to queue/one`);
	expect(r.stderr).toMatch(
		/the lander did not start \(.*EISDIR.*\) — run `node \S*start-lander\.js`/,
	);
});
