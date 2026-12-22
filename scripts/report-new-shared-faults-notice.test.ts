// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { coreFile } from "./lib/core-path-testkit.ts";
import { PROFILES } from "./lib/fault-profiles.js";
import { run } from "./lib/report-new-shared-faults-testkit.ts";
import {
	buildFail,
	commitEnvelope,
	copyIdentityRepoBeforeEach,
	REPO_ROOT,
	repo,
	writeStubChecker,
} from "./lib/shared-fault-repo-testkit.ts";

describe("the notice the session reads", () => {
	copyIdentityRepoBeforeEach();

	function commitOneAddedFault() {
		commitEnvelope({ findings: [] }, "base");
		const child = commitEnvelope(
			{ findings: [buildFail({ file: "CLAUDE.md", rule: 'rule id "x"' })] },
			"adds one fault",
		);
		return child;
	}

	it("names the sha, the checker, the fault and what the red costs, and says it never blocks", () => {
		const child = commitOneAddedFault();

		const { code, out } = run(child, {
			checkers: { "guard-registry": writeStubChecker() },
			cwd: repo.root,
		});
		const text = out.join("\n");

		expect(code).toBe(1);
		expect(text).toContain(child);
		expect(text).toContain("guard-registry");
		expect(text).toContain("CLAUDE.md");
		expect(text).toContain("warns every other session's commit touching docs/");
		expect(text).toContain("REPORTS and never blocks");
		expect(text).toContain("In full, WARNs and context included: node");
		expect(text).toContain(
			`Re-read this notice after a later commit: node ${coreFile("scripts/report-new-shared-faults.js")} ${child}`,
		);
	});

	it("writes no framing at all on a clean commit", () => {
		commitEnvelope({ findings: [] }, "base");
		fs.writeFileSync(path.join(repo.root, "unrelated.txt"), "x");
		repo.git("add", "-A");
		repo.git("commit", "-q", "-m", "clean");
		const child = repo.git("rev-parse", "HEAD").toString().trim();

		const { code, out, err } = run(child, {
			checkers: { "guard-registry": writeStubChecker() },
			cwd: repo.root,
		});

		expect(out).toEqual([]);
		expect(err).toEqual([]);
		expect(code).toBe(0);
	});

	it("degrades to the one merge line, unframed, on a merge that added nothing", () => {
		commitEnvelope({ findings: [] }, "base");
		const defaultBranch = repo
			.git("rev-parse", "--abbrev-ref", "HEAD")
			.toString()
			.trim();

		repo.git("checkout", "-q", "-b", "topic");
		fs.writeFileSync(path.join(repo.root, "topic-only.txt"), "t");
		repo.git("add", "-A");
		repo.git("commit", "-q", "-m", "topic work, no fault");

		repo.git("checkout", "-q", defaultBranch);
		fs.writeFileSync(path.join(repo.root, "main-only.txt"), "m");
		repo.git("add", "-A");
		repo.git("commit", "-q", "-m", "main work");
		repo.git("merge", "-q", "--no-ff", "topic", "-m", "merge topic");
		const merge = repo.git("rev-parse", "HEAD").toString().trim();

		const { code, out } = run(merge, {
			checkers: { "guard-registry": writeStubChecker() },
			cwd: repo.root,
		});

		expect(code).toBe(0);
		expect(out).toHaveLength(1);
		expect(out[0]).toContain("is a merge");
		expect(out.join("\n")).not.toContain("REPORTS and never blocks");
	});

	it("offers a route in that exists and is not a reprint of itself", () => {
		const child = commitOneAddedFault();
		const stub = writeStubChecker();
		const { out } = run(child, {
			checkers: Object.fromEntries(
				Object.keys(PROFILES)
					.filter((p) => p !== "doc-map")
					.map((p) => [p, stub]),
			),
			cwd: repo.root,
		});

		const routes = out.flatMap(
			(l) => l.match(/In full, WARNs and context included: (.*)$/)?.[1] ?? [],
		);
		expect(routes).toHaveLength(Object.keys(PROFILES).length - 1);
		for (const full of routes) {
			const script = full.replace(/^node /, "");
			expect(
				fs.existsSync(path.resolve(REPO_ROOT, script)),
				`a route in names ${script}, which does not exist`,
			).toBe(true);
			expect(full).not.toContain("report-new-shared-faults");
		}
	});
});
