import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { CORE, initialised, made } from "../init-adopter-fixture.ts";
import { shellQuote } from "./sh-quote.mts";

export const OWN_GUARD = "scripts/guard-own.sh";
export const OWN_CHECKER = "scripts/check-own.js";
export const UPGRADE_MESSAGE = "Upgrade workflow-core";

export function unseededAdopter() {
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
						command: `bash "$CLAUDE_PROJECT_DIR"/${OWN_GUARD}`,
					},
				],
			},
		],
	};
	fs.writeFileSync(at, `${JSON.stringify(settings, null, "\t")}\n`);
	fs.mkdirSync(path.join(dir, "scripts"), { recursive: true });
	fs.writeFileSync(path.join(dir, OWN_GUARD), "#!/usr/bin/env bash\n", {
		mode: 0o755,
	});
	fs.writeFileSync(path.join(dir, OWN_CHECKER), "runCheck(SPEC);\n");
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

export const changedPaths = (git: (...args: string[]) => string) =>
	git("status", "--porcelain", "-uall")
		.split("\n")
		.filter(Boolean)
		.map((l) => l.slice(3));
