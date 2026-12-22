// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	CHECKERS_ENV,
	SCRIPT,
} from "./lib/report-new-shared-faults-testkit.ts";
import { runInProcess } from "./lib/run-in-process.js";
import {
	copyIdentityRepoBeforeEach,
	REPO_ROOT,
	repo,
} from "./lib/shared-fault-repo-testkit.ts";

describe("report-new-shared-faults", () => {
	copyIdentityRepoBeforeEach();

	it("pins the real check-guard-registry.js --json envelope shape", () => {
		const envelope = JSON.parse(
			runInProcess(path.join(__dirname, "check-guard-registry.js"), [
				"--root",
				REPO_ROOT,
				"--json",
			]).stdout,
		);

		expect(envelope).toMatchObject({ checker: "guard-registry" });
		expect(Array.isArray((envelope as { findings: unknown }).findings)).toBe(
			true,
		);
	});
});

describe("the notice the session reads", () => {
	copyIdentityRepoBeforeEach();

	it("reads every checker in its real table as a profile the diff knows", () => {
		fs.writeFileSync(path.join(repo.root, "a.txt"), "a");
		repo.git("add", "-A");
		repo.git("commit", "-q", "-m", "base");
		fs.writeFileSync(path.join(repo.root, "a.txt"), "b");
		repo.git("add", "-A");
		repo.git("commit", "-q", "-m", "edit");
		const env: Record<string, string | undefined> = {
			...process.env,
			CLAUDE_PROJECT_DIR: repo.root,
		};
		delete env[CHECKERS_ENV];

		const r = runInProcess(SCRIPT, ["HEAD"], { cwd: repo.root, env });

		expect(r.stderr).toBe("");
		expect(r.status).toBe(0);
	}, 30_000);
});
