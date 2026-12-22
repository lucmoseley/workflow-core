// @vitest-environment node

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { defineTemplate, initGitRepo } from "./git-fixture.ts";
import {
	buildBoundEnv,
	dir,
	HOOK_RUN_TIMEOUT_MS,
	hookBoundSandbox,
	ROOT,
	SLEEPER_S,
} from "./hook-bound-testkit.ts";

// code-edges loads: hook-bound.sh
// code-edges loads: ../review-tier-trailer.js
// code-edges loads: review-tier-trailer.js

hookBoundSandbox();

describe("prepare-commit-msg's steps (#5213)", () => {
	const repoTemplate = defineTemplate((root) => initGitRepo(root, ".no-hooks"));

	const sleeper = `() => require("node:child_process").spawnSync("sleep", ["${SLEEPER_S}"])`;
	const hung = (name: string) => `module.exports = { ${name}: ${sleeper} };\n`;
	const hungSpec = `module.exports = { SPEC: { name: "hung", usage: "hung", run: ${sleeper} } };\n`;
	const SlowPreCommit = "sleep 2\necho PRE-COMMIT-DONE\n";

	const PrepareCommitMsgScripts = [
		"lib",
		"prepare-commit-msg-dispatch.js",
		"check-commit-message-closes.js",
		"review-hold-gate.js",
		"review-tier-trailer.js",
	];

	function prepareCommitMsg(
		preCommit: string,
		message: string,
		steps: Record<string, string>,
		gitDirFiles: string[] = [],
	) {
		const scripts = path.join(dir, "plugin", "scripts");
		fs.mkdirSync(scripts, { recursive: true });
		for (const name of PrepareCommitMsgScripts)
			if (steps[name] === undefined)
				fs.symlinkSync(
					path.join(ROOT, "scripts", name),
					path.join(scripts, name),
				);
		for (const [name, text] of Object.entries(steps))
			fs.writeFileSync(path.join(scripts, name), text);
		const husky = path.join(dir, "husky");
		fs.mkdirSync(husky);
		fs.copyFileSync(
			path.join(ROOT, ".husky", "prepare-commit-msg"),
			path.join(husky, "prepare-commit-msg"),
		);
		fs.writeFileSync(path.join(husky, "pre-commit"), preCommit);
		const repo = path.join(dir, "repo");
		repoTemplate.instantiate(repo);
		for (const name of gitDirFiles)
			fs.writeFileSync(path.join(repo, ".git", name), "HEAD\n");
		const file = path.join(dir, "COMMIT_EDITMSG");
		fs.writeFileSync(file, message);
		const env: NodeJS.ProcessEnv = {
			...buildBoundEnv(path.join(dir, "plugin")),
			WFC_GITLEAKS: "true",
		};
		delete env.CLAUDE_CODE_SESSION_ID;
		delete env.CLAUDE_PROJECT_DIR;
		return spawnSync("sh", [path.join(husky, "prepare-commit-msg"), file], {
			cwd: repo,
			encoding: "utf8",
			env,
			timeout: HOOK_RUN_TIMEOUT_MS,
		});
	}

	const killedLine = () =>
		`prepare-commit-msg: ${path.join(dir, "plugin", "scripts", "prepare-commit-msg-dispatch.js")} ran past its 1 s limit`;

	it("refuses a commit whose closing-keyword scan hangs, killed at the limit", () => {
		const r = prepareCommitMsg("exit 0\n", "subject\n", {
			"check-commit-message-closes.js": hungSpec,
		});
		expect(r.status).not.toBe(0);
		expect(r.stderr).toContain(killedLine());
	});

	it("refuses a cherry-pick whose review hold hangs, killed at the limit", () => {
		const r = prepareCommitMsg(
			"exit 0\n",
			"subject\n",
			{ "review-hold-gate.js": hung("PROGRAM") },
			["CHERRY_PICK_HEAD"],
		);
		expect(r.status).not.toBe(0);
		expect(r.stderr).toContain(killedLine());
	});

	it("does not time the inline pre-commit", () => {
		const r = prepareCommitMsg(SlowPreCommit, "subject\n", {});
		expect(r.stderr).not.toContain("ran past its");
		expect(r.stdout).toContain("PRE-COMMIT-DONE");
		expect(r.status).toBe(0);
	});

	it("times the trailer after the inline pre-commit, the clock resumed", () => {
		const r = prepareCommitMsg(
			SlowPreCommit,
			"subject\n\nReview-Tier: light\n",
			{ "review-tier-trailer.js": hung("PROGRAM") },
		);
		expect(r.stdout).toContain("PRE-COMMIT-DONE");
		expect(r.status).not.toBe(0);
		expect(r.stderr).toContain(killedLine());
	});
});
