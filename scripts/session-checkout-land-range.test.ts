// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { readProjectRuns } from "./lib/commit-runs-testkit.ts";
import { buildLiveHook, SHOWN_LIVE } from "./lib/real-fd-run-testkit.ts";
import {
	checkoutPerCase,
	commitIn,
	git,
	installHooks,
	isolatedLeft,
	landOnOrigin,
	main,
	parents,
	queueTip,
	RANGE_GATE,
	run,
	runShowingHooks,
	tmp,
	worktree,
} from "./lib/session-checkout-testkit.ts";
import { shellQuote } from "./lib/sh-quote.mts";

checkoutPerCase();

const ROOT = path.resolve(__dirname, "..");

it("lands a ticket whose second commit fixes the finding its first carried, judging only the final tree (#8106)", () => {
	expect(run(main, "cut", "one").status).toBe(0);
	const dir = worktree("one");
	installHooks({ "pre-commit": RANGE_GATE });
	commitIn(dir, { "mine.txt": "BAD" }, "first");
	commitIn(dir, { "mine.txt": "fixed" }, "second");
	landOnOrigin({ "theirs.txt": "t" });

	const r = run(dir, "land");

	expect(r.status, r.stderr).toBe(0);
	expect(queueTip()).toBe(git(dir, "rev-parse", "HEAD"));
	expect(isolatedLeft(dir)).toEqual([]);
});

it("refuses a final tree two gates of the real hook refuse, printing both faults first and pushing nothing, the merge commit kept (#8106)", () => {
	expect(run(main, "cut", "one").status).toBe(0);
	const dir = worktree("one");
	commitIn(
		dir,
		{
			"mine.sh": "#!/bin/sh\nif true; then\n        echo hi\nfi\n",
			".husky/pre-commit.local":
				'printf "local: planted %s\\n" fault >&2\nexit 1\n',
		},
		"mine",
	);
	const theirs = landOnOrigin({ "theirs.txt": "t" });
	installHooks({
		"pre-commit": `WFC_PLUGIN_ROOT=${shellQuote(ROOT)} exec sh ${shellQuote(path.join(ROOT, ".husky", "pre-commit"))} "$@"`,
	});

	const r = runShowingHooks(dir, ["land"]);

	expect(r.status).toBe(1);
	const format = r.stderr.indexOf("the format gate refused this commit");
	const local = r.stderr.indexOf("local: planted fault");
	expect(format).toBeGreaterThan(-1);
	expect(local).toBeGreaterThan(format);
	expect(
		r.stderr.indexOf("the range run refused this ticket's merged tree"),
	).toBeGreaterThan(local);
	expect(r.stderr).toContain(
		"nothing was pushed, and any merge commit stays — fix the finding, commit, then land again",
	);
	expect(queueTip()).toBe("");
	expect(parents(dir, "HEAD")).toContain(theirs);
	expect(isolatedLeft(dir)).toEqual([]);
});

it("logs the range run's own hook row and copies its refusing row and file count onto land's row (#8106)", () => {
	expect(run(main, "cut", "one").status).toBe(0);
	const dir = worktree("one");
	commitIn(dir, { "mine.txt": "m" }, "mine");
	landOnOrigin({ "theirs.txt": "t" });
	const hookRow = JSON.stringify({
		kind: "hook",
		route: "range-run",
		gate_set: "range",
		refusing_row: "eslint",
		files: 3,
	});
	installHooks({
		"pre-commit": `case "$*" in --gates=range) printf '%s' ${shellQuote(hookRow)} > "$WFC_HOOK_ROW_INTO"; exit 1 ;; esac`,
	});

	expect(run(dir, "land").status).toBe(1);

	const rows = readProjectRuns(path.join(tmp, "config"));
	expect(rows.find((r) => r.kind === "hook")).toMatchObject({
		route: "range-run",
		gate_set: "range",
		worktree: dir,
	});
	expect(rows.find((r) => r.kind === "land")).toMatchObject({
		outcome: "refused:range",
		range_outcome: "refused",
		range_refusing_row: "eslint",
		range_files: 3,
		range_skipped: false,
	});
});

it("refuses a conflict resolved with content the range run refuses, showing the fault while the hook still runs (#8106, #8308)", () => {
	expect(run(main, "cut", "one").status).toBe(0);
	const dir = worktree("one");
	commitIn(dir, { "shared.txt": "mine" }, "mine");
	landOnOrigin({ "shared.txt": "theirs" });
	expect(run(dir, "land").status).toBe(1);
	const seen = path.join(tmp, "stderr.txt");
	installHooks({
		"pre-commit": `case "$*" in --gates=range) ;; *) exit 0 ;; esac\n[ "$(cat shared.txt)" != BAD ] || {\n${buildLiveHook(seen)}\n}`,
	});
	fs.writeFileSync(path.join(dir, "shared.txt"), "BAD");
	git(dir, "add", "--", "shared.txt");
	git(dir, "commit", "-q", "--no-edit");

	const r = runShowingHooks(dir, ["land"], seen);

	expect(r.status).toBe(1);
	expect(fs.readFileSync(seen, "utf8")).toContain(SHOWN_LIVE);
	expect(queueTip()).toBe("");
});

it("skips the range run where HEAD already sits on its pushed queue ref (#8106)", () => {
	const ran = path.join(tmp, "range-ran");
	expect(run(main, "cut", "one").status).toBe(0);
	const dir = worktree("one");
	commitIn(dir, { "mine.txt": "m" }, "mine");
	expect(run(dir, "land").status).toBe(0);
	installHooks({
		"pre-commit": `case "$*" in --gates=range) echo range >> ${shellQuote(ran)} ;; esac`,
	});

	const r = run(dir, "land");

	expect(r.status, r.stderr).toBe(0);
	expect(r.stderr).toContain("nothing to land");
	expect(fs.existsSync(ran)).toBe(false);
});

it("skips the range run where HEAD already sits on main (#8106)", () => {
	const ran = path.join(tmp, "range-ran");
	expect(run(main, "cut", "one").status).toBe(0);
	const dir = worktree("one");
	installHooks({
		"pre-commit": `case "$*" in --gates=range) echo range >> ${shellQuote(ran)} ;; esac`,
	});

	const r = run(dir, "land");

	expect(r.status, r.stderr).toBe(0);
	expect(r.stderr).toContain("nothing to land");
	expect(fs.existsSync(ran)).toBe(false);
	expect(queueTip()).toBe("");
});

it("lands, saying the range run judged nothing, where no pre-commit hook is installed, as a commit there runs none (#8106)", () => {
	expect(run(main, "cut", "one").status).toBe(0);
	const dir = worktree("one");
	commitIn(dir, { "mine.txt": "m" }, "mine");
	landOnOrigin({ "theirs.txt": "t" });
	installHooks({});

	const r = run(dir, "land");

	expect(r.status, r.stderr).toBe(0);
	expect(r.stderr).toContain("so the range run judged nothing");
	expect(queueTip()).toBe(git(dir, "rev-parse", "HEAD"));
	expect(isolatedLeft(dir)).toEqual([]);
});
