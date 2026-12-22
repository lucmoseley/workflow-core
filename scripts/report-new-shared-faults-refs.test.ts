// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { run } from "./lib/report-new-shared-faults-testkit.ts";
import {
	buildFail,
	commitEnvelope,
	copyIdentityRepoBeforeEach,
	REPO_ROOT,
	repo,
	runCli,
	writeBrokenChecker,
	writeStubChecker,
} from "./lib/shared-fault-repo-testkit.ts";

describe("report-new-shared-faults", () => {
	copyIdentityRepoBeforeEach();

	it("reports a root commit as having nothing to compare, never every fault as new", () => {
		const root = commitEnvelope({ findings: [buildFail()] }, "the only commit");

		const broken = writeBrokenChecker("throw");
		const { code, out, err } = run(root, {
			checkers: { "guard-registry": broken },
			cwd: repo.root,
		});

		expect(code).toBe(0);
		expect(err).toEqual([]);
		expect(out).toHaveLength(1);
		expect(out[0]).toContain("no parent");
	});

	it("compares a merge commit against its first parent only, and says so", () => {
		commitEnvelope({ findings: [] }, "base");
		const defaultBranch = repo
			.git("rev-parse", "--abbrev-ref", "HEAD")
			.toString()
			.trim();

		repo.git("checkout", "-q", "-b", "topic");
		commitEnvelope(
			{ findings: [buildFail({ file: "topic.txt", rule: 'rule id "topic"' })] },
			"topic adds a fault",
		);
		const topicTip = repo.git("rev-parse", "HEAD").toString().trim();

		repo.git("checkout", "-q", defaultBranch);
		fs.writeFileSync(path.join(repo.root, "main-only.txt"), "y");
		repo.git("add", "-A");
		repo.git("commit", "-q", "-m", "main work");
		const mainTip = repo.git("rev-parse", "HEAD").toString().trim();

		repo.git("merge", "-q", "--no-ff", "topic", "-m", "merge topic");
		const merge = repo.git("rev-parse", "HEAD").toString().trim();

		const stub = writeStubChecker();
		const { code, out, err } = run(merge, {
			checkers: { "guard-registry": stub },
			cwd: repo.root,
		});

		expect(err).toEqual([]);
		const text = out.join("\n");
		expect(text).toContain("is a merge");
		expect(text).toContain(mainTip);
		expect(text).not.toContain(topicTip);
		expect(code).toBe(1);
		expect(text).toContain("topic.txt");
	});

	it("refuses (code 2) over reporting faults where one profile's checker is unreadable, even when another profile found a real fault", () => {
		commitEnvelope({ findings: [] }, "base");
		const child = commitEnvelope({ findings: [buildFail()] }, "adds a fault");

		const stub = writeStubChecker();
		const broken = writeBrokenChecker("throw");
		const { code, out, err } = run(child, {
			checkers: { "guard-registry": stub, "guard-test-isolation": broken },
			cwd: repo.root,
		});

		expect(out.join("\n")).toContain("x.txt");
		expect(err.join("\n")).toContain("guard-test-isolation");
		expect(code).toBe(2);
	});

	it("as a subprocess: refuses a ref that does not resolve, naming it", () => {
		const { code, out, err } = runCli("not-a-real-ref-xyz");

		expect(code).toBe(2);
		expect(out).toBe("");
		expect(err).toContain("not-a-real-ref-xyz");
		expect(err).toContain("does not resolve to a commit");
	});

	it("as a subprocess: reports this repo's own root commit as having nothing to compare", () => {
		const root = execFileSync("git", ["rev-list", "--max-parents=0", "HEAD"], {
			cwd: REPO_ROOT,
			encoding: "utf8",
		}).trim();
		expect(root.split("\n")).toHaveLength(1);

		const { code, out, err } = runCli(root);

		expect(code).toBe(0);
		expect(err).toBe("");
		expect(out.trim()).toContain("no parent");
		expect(out.trim()).toContain(root);
	});

	it.each([
		{ attrs: "vendor/*.sh linguist-vendored\n", reported: false, hook: false },
		{ attrs: "vendor/*.sh linguist-vendored\n", reported: false, hook: true },
		{ attrs: "", reported: true, hook: false },
	])(
		"judges a restored vendor/loop.sh by the commit's .gitattributes ($attrs, under a hook's index: $hook) through the real comment gate (#5650)",
		({ attrs, reported, hook }) => {
			fs.writeFileSync(path.join(repo.root, ".gitattributes"), attrs);
			repo.git("add", "-A");
			repo.git("commit", "-q", "--allow-empty", "-m", "base");
			fs.mkdirSync(path.join(repo.root, "vendor"));
			fs.writeFileSync(
				path.join(repo.root, "vendor", "loop.sh"),
				"#!/usr/bin/env bash\n# Restored from upstream: loop until the test passes.\nwhile true; do\n\t# Run once more.\n\tbreak\ndone\n",
			);
			repo.git("add", "-A");
			repo.git("commit", "-q", "-m", "restore vendor/loop.sh");
			const child = repo.git("rev-parse", "HEAD").toString().trim();

			const { code, out, err } = run(child, {
				checkers: {
					"comment-policy": path.join(__dirname, "check-comment-policy.js"),
				},
				cwd: repo.root,
				env: hook
					? {
							GIT_DIR: path.join(repo.root, ".git"),
							GIT_INDEX_FILE: path.join(repo.root, ".git", "index"),
						}
					: {},
			});

			expect(err).toEqual([]);
			expect(code).toBe(reported ? 1 : 0);
			expect(out.join("\n").includes("vendor/loop.sh")).toBe(reported);
		},
	);
});
