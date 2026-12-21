// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	FILED_DIR,
	markerName,
	readWorktreeEdits,
} from "./lib/orphan-filings.js";
import {
	commitIn,
	cut,
	git,
	HOUR,
	main,
	reap,
	reapPerCase,
	strandedOf,
} from "./lib/session-checkout-reap-testkit.ts";
import { worktreeLabel } from "./lib/session-worktrees.js";

reapPerCase();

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
