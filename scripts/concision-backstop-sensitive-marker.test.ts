// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	declare,
	POLICY,
	wroteSql,
} from "./lib/concision-backstop-sensitive-testkit.ts";
import {
	BIG_CODE,
	backstopFixture,
	dir,
	git,
	gitAt,
	ME,
	markersDir,
	record,
	repo,
	run,
	stopIn,
	write,
} from "./lib/concision-backstop-testkit.ts";
import { coreFile } from "./lib/core-path-testkit.ts";
import { cutWorktree } from "./lib/git-fixture.ts";

// code-edges loads: lib/workflow-core-config.js

backstopFixture();

describe("a declared sensitive glob owes the escalated tier at any size — #1618", () => {
	it("names the marker script, and the flags an escalated change adds (#2040)", () => {
		declare(["supabase/migrations/**"]);
		wroteSql();

		const reason = run("stop") ?? "";
		expect(reason).toContain(
			`node ${coreFile("scripts/write-review-marker.js")} --base `,
		);
		expect(reason).toContain(
			"record it with --tier escalated (or mission-critical) --areas 'RLS'",
		);
	});

	it("nags again when a change nagged at the standard tier turns escalated, and then no more", () => {
		declare(["supabase/migrations/**"]);
		write("scripts/mine.ts", `${BIG_CODE}\n`);
		record("scripts/mine.ts", ME);
		expect(run("stop") ?? "").toContain("`standard` review tier is owed");
		expect(run("stop")).toBeNull();

		wroteSql();
		expect(run("stop") ?? "").toContain("`escalated` review tier is owed");
		expect(run("stop")).toBeNull();
	});

	it("names a rejected marker after the escalated nag, and does not announce the tier again when it falls and rises", () => {
		declare(["supabase/migrations/**"]);
		write("scripts/mine.ts", `${BIG_CODE}\n`);
		record("scripts/mine.ts", ME);
		wroteSql();
		expect(run("stop") ?? "").toContain("`escalated` review tier is owed");

		fs.rmSync(path.join(repo, "supabase/migrations/001_rls.sql"));
		fs.writeFileSync(
			path.join(markersDir(), `.codereview-pass-${ME}`),
			`base=${"0".repeat(40)}\nfindings=2\n`,
		);
		const reason = run("stop") ?? "";
		expect(reason).toContain("`standard` review tier is owed");
		expect(reason).toContain("was rejected — its base= names a commit");

		wroteSql();
		expect(run("stop")).toBeNull();
	});

	describe("a marker on an escalated change", () => {
		const reviewed = (lines: string) => {
			const base = fs
				.readFileSync(path.join(markersDir(), `.concision-base-${ME}`), "utf8")
				.trim();
			fs.mkdirSync(markersDir(), { recursive: true });
			fs.writeFileSync(
				path.join(markersDir(), `.codereview-pass-${ME}`),
				`base=${base}\nfindings=2\n${lines}`,
			);
		};

		it.each([
			["no tier= line", "", "it has no tier= line"],
			[
				"tier=standard",
				"tier=standard\nareas=RLS\n",
				"its tier= is 'standard'",
			],
			[
				"areas= missing the matched area",
				"tier=escalated\nareas=money\n",
				"its areas= does not name RLS",
			],
		])(
			"leaves the nag firing on a one-line .sql change with %s, quoting why",
			(_, lines, fault) => {
				declare(["supabase/migrations/**"]);
				wroteSql();
				reviewed(lines);

				const reason = run("stop") ?? "";
				expect(reason).toContain("`escalated` review tier is owed");
				expect(reason).toContain(`was rejected — ${fault}`);
			},
		);

		it("nags on an escalated change landed by fast-forward from a worktree, rejecting a standard review's marker", () => {
			declare(["supabase/migrations/**"]);
			const wt = path.join(dir, "wt");
			const rel = "supabase/migrations/001_rls.sql";
			gitAt(repo, "worktree", "add", "-q", "--detach", wt);
			fs.mkdirSync(path.dirname(path.join(wt, rel)), { recursive: true });
			fs.writeFileSync(path.join(wt, rel), POLICY);
			record(rel, ME);
			gitAt(wt, "add", rel);
			gitAt(wt, "commit", "-qm", "rls", "--", rel);
			git("merge", "-q", "--ff-only", gitAt(wt, "rev-parse", "HEAD").trim());
			reviewed("tier=standard\nareas=RLS\n");

			const reason = run("stop") ?? "";
			expect(reason).toContain("`escalated` review tier is owed");
			expect(reason).toContain(rel);
			expect(reason).toContain("was rejected — its tier= is 'standard'");
		});

		it("names a worktree's own declared areas, not the shared tree's", () => {
			declare(["supabase/migrations/**"]);
			const wt = cutWorktree(repo);
			declare(["app/money/**"], wt, "money");
			for (const rel of [
				"supabase/migrations/001_rls.sql",
				"app/money/pay.ts",
			]) {
				fs.mkdirSync(path.dirname(path.join(wt, rel)), { recursive: true });
				fs.writeFileSync(path.join(wt, rel), POLICY);
				record(rel, ME, wt);
			}
			const reason = stopIn(wt) ?? "";
			expect(reason).toContain("declared sensitive paths (money)");
			expect(reason).not.toContain("RLS");
		});

		it.each([
			"tier=escalated\nareas=RLS\n",
			"tier=mission-critical\nareas=money, RLS\n",
		])(
			"is silent once the marker records an upper tier naming every area: %j",
			(lines) => {
				declare(["supabase/migrations/**"]);
				wroteSql();
				reviewed(lines);

				expect(run("stop")).toBeNull();
			},
		);
	});
});
