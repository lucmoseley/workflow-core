// @vitest-environment node

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	BIG_CODE,
	backstopFixture,
	git,
	gitAt,
	ledgerFor,
	ME,
	markersDir,
	OTHER,
	PARAGRAPH,
	record,
	repo,
	run,
	template,
	write,
} from "./lib/concision-backstop-testkit.ts";
import { mkScratchDir } from "./lib/git-fixture.ts";

backstopFixture();

describe("attribution — the mantahostels#114 regression", () => {
	it("bills nothing to a session that wrote nothing, however busy the tree", () => {
		write("docs/theirs.md", PARAGRAPH);
		git("add", "docs/theirs.md");
		git("commit", "-qm", "parallel session's prose");
		write("scripts/theirs.ts", "export const x = 1;\n");
		record("docs/theirs.md", OTHER);
		record("scripts/theirs.ts", OTHER);

		expect(run("stop")).toBeNull();
	});

	it("bills a parallel session's committed prose to nobody", () => {
		write("docs/theirs.md", PARAGRAPH);
		git("add", "docs/theirs.md");
		git("commit", "-qm", "theirs");
		record("docs/theirs.md", OTHER);
		write("docs/mine.md", "three short words\n");
		record("docs/mine.md", ME);

		expect(run("stop")).toBeNull();
	});

	it("bills a parallel session's untracked code to nobody", () => {
		write("scripts/proving-run.ts", "export const harness = 1;\n");
		record("scripts/proving-run.ts", OTHER);
		write("docs/mine.md", "mine\n");
		record("docs/mine.md", ME);

		expect(run("stop")).toBeNull();
	});

	it("still demands a concision pass for prose this session wrote", () => {
		write("docs/mine.md", PARAGRAPH);
		record("docs/mine.md", ME);

		const reason = run("stop");
		expect(reason).toContain("concision-pass");
		expect(reason).toContain("docs/mine.md");
	});

	it("still demands a review for code this session wrote", () => {
		write("scripts/mine.ts", `${BIG_CODE}\n`);
		record("scripts/mine.ts", ME);

		const reason = run("stop");
		expect(reason).toContain("code-review");
		expect(reason).toContain("scripts/mine.ts");
	});

	it("counts only its own words when both sessions wrote prose", () => {
		write("docs/theirs.md", `${PARAGRAPH}${PARAGRAPH}${PARAGRAPH}`);
		record("docs/theirs.md", OTHER);
		write("docs/mine.md", PARAGRAPH);
		record("docs/mine.md", ME);

		const reason = run("stop");
		expect(reason).toContain("docs/mine.md");
		expect(reason).not.toContain("docs/theirs.md");
		expect(reason).toMatch(/roughly 6\d net words/);
	});

	it("matches ledger paths whole, so a prefix cannot borrow the credit", () => {
		write("docs/mine.md", "short\n");
		record("docs/mine.md", ME);
		write("docs/mine.md.bak", PARAGRAPH);

		expect(run("stop")).toBeNull();
	});

	it("bills a non-ASCII path, which git would otherwise render escaped", () => {
		write("docs/café.md", PARAGRAPH);
		record("docs/café.md", ME);

		expect(run("stop")).toContain("café");
	});

	it("bills nothing for a file changed only in the tree, never by a tool", () => {
		write("docs/generated.md", PARAGRAPH);

		expect(run("stop")).toBeNull();
	});

	it("bills nothing when the ledger cannot be read at all", () => {
		write("docs/mine.md", PARAGRAPH);
		record("docs/mine.md", ME);
		fs.chmodSync(ledgerFor(ME), 0o000);

		expect(run("stop")).toBeNull();
	});
});

describe("baseline validity", () => {
	it("diffs against the merge base when the recorded base is off the branch", () => {
		const root = git("rev-parse", "HEAD").trim();
		write("docs/mine.md", PARAGRAPH);
		git("add", "docs/mine.md");
		git("commit", "-qm", "later rewritten off the branch");
		const orphan = git("rev-parse", "HEAD").trim();
		git("branch", "keep-alive");
		git("reset", "-q", "--hard", root);
		fs.writeFileSync(
			path.join(markersDir(), `.concision-base-${ME}`),
			`${orphan}\n`,
		);

		expect(
			spawnSync("git", ["cat-file", "-e", `${orphan}^{commit}`], { cwd: repo })
				.status,
		).toBe(0);
		expect(
			spawnSync("git", ["merge-base", "--is-ancestor", orphan, "HEAD"], {
				cwd: repo,
			}).status,
		).not.toBe(0);

		write("docs/mine.md", PARAGRAPH);
		record("docs/mine.md", ME);

		expect(run("stop")).toContain("docs/mine.md");
	});
});

describe("the copied fixture is isolated from its template (mantahostels#2068, mantahostels#2076)", () => {
	const freshCopy = () => {
		const fresh = mkScratchDir("backstop-fresh-");
		template.instantiate(fresh);
		return fresh;
	};

	it("a commit made in the copy leaves the template untouched", () => {
		write("b.md", "b\n");
		git("add", "b.md");
		git("commit", "-qm", "only in the copy", "--", "b.md");
		expect(git("log", "--oneline")).toContain("only in the copy");

		const fresh = freshCopy();
		try {
			expect(gitAt(path.join(fresh, "repo"), "log", "--oneline")).not.toContain(
				"only in the copy",
			);
		} finally {
			fs.rmSync(fresh, { recursive: true, force: true });
		}
	});
});
