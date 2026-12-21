// @vitest-environment node
// #8356
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { failOpenLogPath } from "./guard-log-fixture.ts";
import {
	COMMIT_BUDGET_MS,
	CORE,
	commitThroughHooks,
	initialised,
	made,
	rangeRunThroughHook,
	upgradeAfterInit,
} from "./init-adopter-fixture.ts";
import { HAS_GITLEAKS } from "./lib/gitleaks-testkit.ts";
import { allRegistrations, buildCommandLine } from "./lib/registrations.js";
import { runInProcess } from "./lib/run-in-process.js";
import { shellQuote } from "./lib/sh-quote.mts";

describe("an unseeded adopter's first commit after upgrade (#1671)", () => {
	const ownGuard = "scripts/guard-own.sh";
	const ownChecker = "scripts/check-own.js";

	function unseededAdopter() {
		const { dir, git } = initialised("A");
		for (const rel of [
			".claude/registrations.json",
			".claude/guard-fire-needles.json",
		])
			fs.rmSync(path.join(dir, rel));
		// #1839
		fs.writeFileSync(
			path.join(dir, ".husky/pre-commit"),
			`#!/usr/bin/env sh\nWFC_PLUGIN_ROOT=${shellQuote(CORE)}\nexport WFC_PLUGIN_ROOT\n`,
		);
		const at = path.join(dir, ".claude/settings.json");
		const settings = JSON.parse(fs.readFileSync(at, "utf8"));
		delete settings.env.CLAUDE_CODE_DISABLE_BG_SHELL_PRESSURE_REAP;
		settings.hooks = {
			PreToolUse: [
				{
					matcher: "Bash",
					hooks: [
						{
							type: "command",
							command: `bash "$CLAUDE_PROJECT_DIR"/${ownGuard}`,
						},
					],
				},
			],
		};
		fs.writeFileSync(at, `${JSON.stringify(settings, null, "\t")}\n`);
		fs.mkdirSync(path.join(dir, "scripts"), { recursive: true });
		fs.writeFileSync(path.join(dir, ownGuard), "#!/usr/bin/env bash\n", {
			mode: 0o755,
		});
		fs.writeFileSync(path.join(dir, ownChecker), "runCheck(SPEC);\n");
		git("add", "-A");
		git("-c", "core.hooksPath=/dev/null", "commit", "-qm", "before upgrade");
		const tree = `${dir}-session`;
		made.push(tree);
		git("worktree", "add", "-q", "--detach", tree);
		return {
			dir: tree,
			git: (...args: string[]) =>
				execFileSync("git", args, { cwd: tree, encoding: "utf8" }),
		};
	}

	const readHookLines = (dir: string) =>
		allRegistrations(
			JSON.parse(
				fs.readFileSync(path.join(dir, ".claude/settings.json"), "utf8"),
			),
		).map(buildCommandLine);

	it.skipIf(!HAS_GITLEAKS)(
		"lands the whole change set through the registry guard, the range run and the husky stack (#8106)",
		() => {
			const { dir, git } = unseededAdopter();
			const hooksBefore = readHookLines(dir);
			upgradeAfterInit(dir);
			// #1671
			expect(readHookLines(dir)).toEqual(hooksBefore);

			const changed = git("status", "--porcelain", "-uall")
				.split("\n")
				.filter(Boolean)
				.map((l) => l.slice(3));
			expect(changed).toEqual(
				expect.arrayContaining([
					".claude/settings.json",
					".claude/registrations.json",
					".claude/guard-fire-needles.json",
					".husky/pre-commit",
				]),
			);
			const message = "Upgrade workflow-core";
			const config = fs.mkdtempSync(path.join(os.tmpdir(), "adopter-config-"));
			made.push(config);
			const env = {
				...process.env,
				CLAUDE_PROJECT_DIR: dir,
				CLAUDE_CONFIG_DIR: config,
			};
			const guardOn = (paths: string[]) => {
				git("add", "-N", "--", ...paths);
				return runInProcess(
					path.join(__dirname, "guard-dispatch.js"),
					["--only", "guard-registry-atomicity"],
					{
						cwd: dir,
						env,
						stdin: JSON.stringify({
							hook_event_name: "PreToolUse",
							session_id: "upgrader",
							tool_name: "Bash",
							tool_input: {
								command: `git commit -m "${message}" -- ${paths.join(" ")}`,
							},
						}),
					},
				);
			};

			const allowed = guardOn(changed);
			expect(allowed.status).toBe(0);
			expect(allowed.stdout).not.toContain('"deny"');
			expect(fs.existsSync(failOpenLogPath(config, dir))).toBe(false);
			const extra = "scripts/guard-new.sh";
			fs.writeFileSync(path.join(dir, extra), "#!/usr/bin/env bash\n");
			const refused = guardOn([...changed, extra]);
			expect(refused.stdout).toContain('"deny"');
			expect(refused.stdout).toContain(extra);
			git("rm", "-q", "--cached", "--", extra);
			fs.rmSync(path.join(dir, extra));

			const range = rangeRunThroughHook(dir, changed, env);
			const rangeOutput = `${range.stdout}\n${range.stderr}`;
			expect(rangeOutput).not.toMatch(/^(FAIL|BROKEN):/m);
			expect(range.status).toBe(0);
			expect(rangeOutput).toContain(`${ownGuard} has no sibling test`);
			expect(rangeOutput).toContain(`${ownChecker} is run by no husky hook`);
			expect(rangeOutput).toMatch(/inherited fault/);
			const commit = commitThroughHooks(dir, message, changed, env);
			expect(`${commit.stdout}\n${commit.stderr}`).not.toMatch(
				/^(FAIL|BROKEN):/m,
			);
			expect(commit.status).toBe(0);
		},
		COMMIT_BUDGET_MS,
	);
});
