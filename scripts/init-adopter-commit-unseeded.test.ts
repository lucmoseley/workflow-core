// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { failOpenLogPath } from "./guard-log-fixture.ts";
import {
	COMMIT_BUDGET_MS,
	made,
	rangeRunThroughHook,
	upgradeAfterInit,
} from "./init-adopter-fixture.ts";
import { HAS_GITLEAKS } from "./lib/gitleaks-testkit.ts";
import {
	changedPaths,
	OWN_CHECKER,
	OWN_GUARD,
	UPGRADE_MESSAGE,
	unseededAdopter,
} from "./lib/init-adopter-unseeded-testkit.ts";
import { allRegistrations, buildCommandLine } from "./lib/registrations.js";
import { runInProcess } from "./lib/run-in-process.js";

describe("an unseeded adopter's first commit after upgrade (#1671)", () => {
	const readHookLines = (dir: string) =>
		allRegistrations(
			JSON.parse(
				fs.readFileSync(path.join(dir, ".claude/settings.json"), "utf8"),
			),
		).map(buildCommandLine);

	it.skipIf(!HAS_GITLEAKS)(
		"lands the whole change set through the registry guard and the range run (#8106)",
		() => {
			const { dir, git } = unseededAdopter();
			const hooksBefore = readHookLines(dir);
			upgradeAfterInit(dir);
			// #1671
			expect(readHookLines(dir)).toEqual(hooksBefore);

			const changed = changedPaths(git);
			expect(changed).toEqual(
				expect.arrayContaining([
					".claude/settings.json",
					".claude/registrations.json",
					".claude/guard-fire-needles.json",
					".husky/pre-commit",
				]),
			);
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
								command: `git commit -m "${UPGRADE_MESSAGE}" -- ${paths.join(" ")}`,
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
			expect(rangeOutput).toContain(`${OWN_GUARD} has no sibling test`);
			expect(rangeOutput).toContain(`${OWN_CHECKER} is run by no husky hook`);
			expect(rangeOutput).toMatch(/inherited fault/);
		},
		COMMIT_BUDGET_MS,
	);
});
