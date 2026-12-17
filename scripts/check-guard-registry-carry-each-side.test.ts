// @vitest-environment node
// #8184

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	buildEnv,
	eachSideChanged,
	GUARD,
	repoFrom,
} from "./lib/guard-registry-carry-testkit.ts";
import { ANCHORS, readAnchors, run } from "./lib/guard-registry-testkit.ts";

describe("a merge carries a row whose sides changed different files of its closure (#4514), or one file git merged cleanly (#6784)", () => {
	it("commits the merge with the row fresh, no --review run, where each side changed a different library", () => {
		const { root, git, tryGit, hooks, fresh } = repoFrom(eachSideChanged);
		const before = readAnchors(root)[GUARD];
		hooks();

		git("merge", "--no-ff", "--no-commit", "side");
		const r = tryGit("commit", "--no-edit");

		expect(r.status, r.stderr).toBe(0);
		expect(r.stderr).toContain(`carried ${GUARD} across the merge`);
		expect(git("log", "-1", "--format=%P").trim().split(" ")).toHaveLength(2);
		const committed = JSON.parse(git("show", `HEAD:${ANCHORS}`));
		expect(committed[GUARD]).not.toBe(before);
		expect(git("status", "--porcelain")).toBe("");
		expect(fresh()).toBe(true);
	});

	it("refuses a plain `git merge` at pre-merge-commit, whose tree is already written, and `git commit --no-edit` finishes it carried", () => {
		const { git, tryGit, hooks, fresh } = repoFrom(eachSideChanged);
		hooks();

		const merged = tryGit("merge", "--no-ff", "--no-edit", "side");
		expect(merged.status).not.toBe(0);
		expect(merged.stderr).toContain(`carries ${GUARD} across the merge`);
		expect(merged.stderr).toContain("git commit --no-edit");

		const r = tryGit("commit", "--no-edit");
		expect(r.status, r.stderr).toBe(0);
		expect(git("log", "-1", "--format=%P").trim().split(" ")).toHaveLength(2);
		expect(fresh()).toBe(true);
	});

	it("stages nothing under a hook whose index git has already read, as prepare-commit-msg's under --no-verify, and still refuses", () => {
		const { root, git } = repoFrom(eachSideChanged);
		git("merge", "--no-ff", "--no-commit", "side");
		const staged = git("show", `:${ANCHORS}`);

		const r = run(root, ["--against", "HEAD"], {
			env: { ...buildEnv(root), WFC_INDEX_FROZEN: "1" },
		});

		expect(r.code).toBe(1);
		expect(r.report).toContain(`carries ${GUARD} across the merge`);
		expect(r.report).toContain("git commit --no-edit");
		expect(git("show", `:${ANCHORS}`)).toBe(staged);
	});

	it("archives only the index on a second gate over an unchanged HEAD and merged-in head, every other side read from the baseline cache", () => {
		const { root, git, isolateCache } = repoFrom(eachSideChanged);
		isolateCache();
		git("merge", "--no-ff", "--no-commit", "side");
		const gate = (trace: string) =>
			run(root, ["--against", "HEAD"], {
				env: { ...buildEnv(root), WFC_INDEX_FROZEN: "1", GIT_TRACE: trace },
			});
		const archives = (trace: string) =>
			fs
				.readFileSync(trace, "utf8")
				.split("\n")
				.filter((l) => l.includes("git archive")).length;
		const [cold, warm] = ["cold", "warm"].map((n) =>
			path.join(root, ".git", `trace-${n}`),
		);

		const first = gate(cold);
		const second = gate(warm);

		expect(first.code).toBe(1);
		expect(second.code).toBe(1);
		expect(second.json).toEqual(first.json);
		expect(archives(cold)).toBe(3);
		expect(archives(warm)).toBe(1);
	});
});
