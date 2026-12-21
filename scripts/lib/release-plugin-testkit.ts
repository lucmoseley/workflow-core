import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach } from "vitest";
import { MAIN_SCRIPTS } from "./core-hooks-testkit.ts";
import { initGitRepo } from "./git-fixture.ts";
import { runInProcess } from "./run-in-process.js";

export const SCRIPT = path.resolve(__dirname, "..", "release-plugin.js");
export const PLUGIN_ROOT = ["$", "{CLAUDE_PLUGIN_ROOT}"].join("");

export let dir: string;
export const git = (...args: string[]) =>
	execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
export const write = (rel: string, body: string) => {
	fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
	fs.writeFileSync(path.join(dir, rel), body);
};
export const landed = () =>
	git("update-ref", "refs/remotes/origin/main", "HEAD");
export const priorRelease = (tag: string) =>
	git("tag", "-a", tag, "-m", "prior release", "HEAD");
export const run = (
	env: NodeJS.ProcessEnv = {},
	{ onMain = true, args = [] as string[] } = {},
) => {
	if (onMain) landed();
	return runInProcess(SCRIPT, args, {
		cwd: dir,
		env: {
			...process.env,
			CLAUDE_PROJECT_DIR: dir,
			...env,
		},
	});
};
export const dryRunAdopter = (adopter: string, env: NodeJS.ProcessEnv = {}) =>
	run(env, { args: ["--dry-run-adopter", adopter] });
export const manifests = (version: string, ref: string) => {
	write(".claude-plugin/plugin.json", JSON.stringify({ name: "p", version }));
	write(
		".claude-plugin/marketplace.json",
		JSON.stringify({
			plugins: [
				{ name: "other", source: { source: "url", ref: `v${version}` } },
				{ name: "p", source: { source: "url", ref } },
			],
		}),
	);
};

beforeEach(() => {
	const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "plugin-release-"));
	dir = path.join(tmp, "repo");
	fs.mkdirSync(path.join(tmp, "no-hooks"));
	initGitRepo(dir, path.join(tmp, "no-hooks"));
	manifests("2.3.4", "v2.3.4");
	write("package.json", "{}");
	write("scripts/guard.sh", "#!/bin/sh\nexit 0\n");
	fs.chmodSync(path.join(dir, "scripts/guard.sh"), 0o755);
	write("scripts/guard.test.ts", "");
	write(".claude/skills/s/SKILL.md", "run `scripts/guard.sh`\n");
	write(
		"self-plugin/hooks/hooks.json",
		JSON.stringify({
			hooks: {
				Stop: [
					{
						hooks: [
							{
								type: "command",
								command: `${MAIN_SCRIPTS}guard.sh`,
							},
						],
					},
				],
			},
		}),
	);
	git("add", "--all");
	git("commit", "-qm", "fixture");
});
afterEach(() => fs.rmSync(path.dirname(dir), { recursive: true, force: true }));
