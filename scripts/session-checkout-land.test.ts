// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { escapeRe } from "./lib/regex-group.mts";
import { runInProcess } from "./lib/run-in-process.js";
import {
	buildEnv,
	checkoutPerCase,
	commitIn,
	core,
	git,
	installHooks,
	landerHolder,
	landOnOrigin,
	main,
	mainTip,
	markers,
	origin,
	parents,
	queueTip,
	run,
	SCRIPT,
	tmp,
	worktree,
} from "./lib/session-checkout-testkit.ts";
import { shellQuote } from "./lib/sh-quote.mts";

checkoutPerCase();

it("lands a worktree: merges the moved origin/main, the merge commit running the per-commit set and the range run the content set, and pushes its queue ref, leaving main to the lander", () => {
	const ran = path.join(tmp, "merge-hook-ran");
	expect(run(main, "cut", "one").status).toBe(0);
	const dir = worktree("one");
	const mine = commitIn(dir, { "mine.txt": "m" }, "mine");
	const theirs = landOnOrigin({ "theirs.txt": "t" });
	installHooks({
		"pre-commit": `case "$*" in --gates=range) echo range >> ${shellQuote(ran)} ;; *) echo commit >> ${shellQuote(ran)} ;; esac`,
	});

	const r = run(dir, "land");

	expect(r.status, r.stderr).toBe(0);
	const head = git(dir, "rev-parse", "HEAD");
	expect(queueTip()).toBe(head);
	expect(mainTip()).toBe(theirs);
	expect(git(origin, "branch", "--list", "landing")).toBe("");
	expect(parents(dir, head)).toEqual([mine, theirs]);
	expect(fs.readFileSync(ran, "utf8")).toBe("commit\nrange\n");
	expect(r.stderr).toMatch(
		new RegExp(
			`pushed ${escapeRe(head)} to queue/one, origin/main merged in first; the range run passed in \\d+ s`,
		),
	);
	expect(r.stderr).toContain(
		`It has not landed: the queue lander moves main to it once the full suite passes. Wait on its outcome with \`node ${core("landing-status.js")} --wait\`, run in the background (\`run_in_background\`): it exits the moment the lander lands or drops it, so no timer is guessed.`,
	);
	const started = `SKIP: a lander is already running (pid ${landerHolder?.pid})`;
	expect(r.stderr).toContain(started);
	expect(fs.readFileSync(path.join(markers(), ".lander.log"), "utf8")).toBe(
		`${started}\n`,
	);
});

it("tells a background job to end on `result:` naming its pushed commits as queued, not to wait (#5501)", () => {
	expect(run(main, "cut", "one").status).toBe(0);
	const dir = worktree("one");
	commitIn(dir, { "mine.txt": "m" }, "mine");

	const r = runInProcess(SCRIPT, ["land"], {
		cwd: dir,
		env: { ...buildEnv(), CLAUDE_JOB_DIR: path.join(tmp, "job") },
	});

	expect(r.status, r.stderr).toBe(0);
	expect(r.stderr).toContain(
		`It has not landed: the queue lander moves main to it once the full suite passes. In a background job, end on \`result:\`, naming these commits as queued for the lander, not on main; a drop goes to the lander's own \`Fix queue/<name>\` ticket. Only where your next step needs them on main, wait with \`node ${core("landing-status.js")} --wait --for "<that step>"\`.`,
	);
	expect(r.stderr).not.toContain("Wait on its outcome");
});

it("pushes a worktree already ahead of origin/main with no merge, and lands nothing where HEAD is on main or its queue ref", () => {
	expect(run(main, "cut", "one").status).toBe(0);
	const dir = worktree("one");

	const idle = run(dir, "land");
	const mine = commitIn(dir, { "mine.txt": "m" }, "mine");
	const ahead = run(dir, "land");
	const again = run(dir, "land");

	expect(idle.status, idle.stderr).toBe(0);
	expect(idle.stderr).toContain("nothing to land");
	expect(ahead.status, ahead.stderr).toBe(0);
	expect(ahead.stderr).toContain(`pushed ${mine} to queue/one\n`);
	expect(queueTip()).toBe(mine);
	expect(git(dir, "rev-parse", "HEAD")).toBe(mine);
	expect(again.status, again.stderr).toBe(0);
	expect(again.stderr).toContain("on origin/main or origin/queue/one already");
});

it("reports a push refused as no fast-forward of its queue ref with the merge route, records its row, and lands once merged", () => {
	expect(run(main, "cut", "one").status).toBe(0);
	const dir = worktree("one");
	const first = commitIn(dir, { "mine.txt": "m" }, "mine");
	expect(run(dir, "land").status).toBe(0);
	git(dir, "reset", "-q", "--hard", "HEAD~1");
	commitIn(dir, { "redone.txt": "r" }, "redone");

	const refused = run(dir, "land");

	expect(refused.status).toBe(1);
	expect(refused.stderr).toContain(
		"the push is no fast-forward: your queue ref holds a commit HEAD lacks, so HEAD was rewritten after a push — merge `origin/queue/one` into HEAD, then land again",
	);
	expect(queueTip()).toBe(first);
	const projects = path.join(tmp, "config", "projects");
	const rows = fs
		.readdirSync(projects)
		.flatMap((d) => {
			const log = path.join(projects, d, "divergence.log");
			return fs.existsSync(log)
				? fs.readFileSync(log, "utf8").split("\n").filter(Boolean)
				: [];
		})
		.map((line) => line.split("\t"));
	expect(rows.map((r) => [...r.slice(2, 6), r[7]])).toEqual([
		["land", "1", "1", "diverged", "origin/queue/one"],
	]);

	git(dir, "merge", "-q", "--no-edit", "origin/queue/one");
	const second = run(dir, "land");

	expect(second.status, second.stderr).toBe(0);
	const head = git(dir, "rev-parse", "HEAD");
	expect(queueTip()).toBe(head);
	expect(parents(dir, head)[1]).toBe(first);
});
