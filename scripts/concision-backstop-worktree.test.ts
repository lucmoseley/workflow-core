// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	backstopFixture,
	cfg,
	ME,
	PARAGRAPH,
	record,
	repo,
	stopIn,
	write,
} from "./lib/concision-backstop-testkit.ts";
import { cutWorktree, mkDirOutsideRepo } from "./lib/git-fixture.ts";
import { readGuardErrorsLog } from "./lib/guard-errors-log-testkit.ts";

backstopFixture();

describe("the session's own worktree (#4243)", () => {
	it("reads the payload's worktree, not the main checkout the hook runs from (#4271)", () => {
		const wt = cutWorktree(repo);
		fs.mkdirSync(path.join(wt, "docs"));
		fs.writeFileSync(path.join(wt, "docs", "mine.md"), PARAGRAPH);
		record("docs/mine.md", ME, wt);
		expect(stopIn(wt, repo)).toContain("docs/mine.md");
	});

	it("logs its fail-open where git names no session tree (#4271)", () => {
		const outside = mkDirOutsideRepo("backstop-outside-");
		try {
			expect(stopIn(outside, repo)).toBeNull();
			expect(readGuardErrorsLog(cfg)).toContain(
				`git named no session tree for ${outside}`,
			);
		} finally {
			fs.rmSync(outside, { recursive: true, force: true });
		}
	});

	it("demands the pass for prose this session wrote in its worktree", () => {
		const wt = cutWorktree(repo);
		fs.mkdirSync(path.join(wt, "docs"));
		fs.writeFileSync(path.join(wt, "docs", "mine.md"), PARAGRAPH);
		record("docs/mine.md", ME, wt);
		const reason = stopIn(wt);
		expect(reason).toContain("concision-pass");
		expect(reason).toContain("docs/mine.md");
	});

	it("bills nothing from the main checkout's prose to a session in its worktree", () => {
		const wt = cutWorktree(repo);
		write("docs/mine.md", PARAGRAPH);
		record("docs/mine.md", ME);
		expect(stopIn(wt)).toBeNull();
	});
});
