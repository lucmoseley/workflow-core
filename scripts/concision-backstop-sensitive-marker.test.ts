// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	declare,
	wroteSql,
} from "./lib/concision-backstop-sensitive-testkit.ts";
import {
	BIG_CODE,
	backstopFixture,
	ME,
	markersDir,
	record,
	repo,
	run,
	write,
} from "./lib/concision-backstop-testkit.ts";
import { coreFile } from "./lib/core-path-testkit.ts";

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
});
