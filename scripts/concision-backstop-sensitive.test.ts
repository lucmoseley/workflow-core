// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	declare,
	POLICY,
	wroteSql,
} from "./lib/concision-backstop-sensitive-testkit.ts";
import {
	BIG_CODE,
	backstopFixture,
	cfg,
	git,
	ME,
	OTHER,
	record,
	run,
	write,
} from "./lib/concision-backstop-testkit.ts";
import { readGuardErrorsLog } from "./lib/guard-errors-log-testkit.ts";
import { readRuleText } from "./lib/rule-text.js";

backstopFixture();

describe("a declared sensitive glob owes the escalated tier at any size — #1618", () => {
	it("nags on a one-line .sql change under a declared glob, naming the tier and the area", () => {
		declare(["supabase/migrations/**"]);
		wroteSql();

		const reason = run("stop") ?? "";
		expect(reason).toContain("`escalated` review tier is owed");
		expect(reason).toContain("declared sensitive paths (RLS)");
		expect(reason).toContain("supabase/migrations/001_rls.sql");
		expect(reason).toContain(
			"one `Agent` call for the Standards axis and one carrying every other axis; on a change touching a declared sensitive path, one per review axis plus one or two more",
		);
	});

	it("keeps the escalated review before the commit, never the standard tier's dispatch-then-commit order (#6220)", () => {
		declare(["supabase/migrations/**"]);
		wroteSql();

		const reason = run("stop") ?? "";
		expect(reason).toContain(
			"finishing it before the commit, as rule:review-hold says",
		);
		expect(reason).not.toContain(readRuleText("review-order"));
		expect(reason).not.toContain("--reviewed");
	});

	it("counts a committed change too", () => {
		declare(["supabase/migrations/**"]);
		wroteSql();
		git("add", "supabase/migrations/001_rls.sql");
		git("commit", "-qm", "rls", "--", "supabase/migrations/001_rls.sql");

		expect(run("stop") ?? "").toContain("`escalated` review tier is owed");
	});

	it("stays silent on the same change where no glob covers it", () => {
		declare(["app/money/**"]);
		wroteSql();

		expect(run("stop")).toBeNull();
	});

	it("stays silent on a neighbour's write under the glob", () => {
		declare(["supabase/migrations/**"]);
		write("supabase/migrations/001_rls.sql", POLICY);
		record("supabase/migrations/001_rls.sql", OTHER);
		write("docs/mine.md", "three short words\n");
		record("docs/mine.md", ME);

		expect(run("stop")).toBeNull();
	});

	it("logs a declaration the matcher cannot read, and falls to the standard tier", () => {
		write(".claude/workflow-core.json", "{ not json");
		wroteSql();
		write("scripts/mine.ts", `${BIG_CODE}\n`);
		record("scripts/mine.ts", ME);

		expect(run("stop") ?? "").toContain("`standard` review tier is owed");
		expect(readGuardErrorsLog(cfg)).toContain("lib/sensitive-paths.js failed");
	});

	it("names the standard tier on code no glob covers", () => {
		declare(["supabase/migrations/**"]);
		write("scripts/mine.ts", `${BIG_CODE}\n`);
		record("scripts/mine.ts", ME);

		const reason = run("stop") ?? "";
		expect(reason).toContain("`standard` review tier is owed");
		expect(reason).not.toContain("`escalated`");
	});
});
