import fs from "node:fs";
import path from "node:path";
import { NO_TIMEOUT, spawnRaw } from "./child-spawn.js";
import { execGit, GIT_TIMEOUT_MS } from "./git.js";

export function readPreCommitHook(
	dir: string,
	timeout: number = GIT_TIMEOUT_MS,
): { hook: string; executable: boolean } {
	const hook = path.resolve(
		dir,
		execGit(["rev-parse", "--git-path", "hooks/pre-commit"], {
			cwd: dir,
			encoding: "utf8",
			timeout,
		}).trim(),
	);
	try {
		fs.accessSync(hook, fs.constants.X_OK);
		return { hook, executable: true };
	} catch {
		return { hook, executable: false };
	}
}

export const runRangeHook = (
	hook: string,
	dir: string,
	env: NodeJS.ProcessEnv,
	stdio: "pipe" | 2,
) =>
	spawnRaw(hook, ["--gates=range"], {
		cwd: dir,
		env,
		stdio: ["ignore", stdio, stdio],
		timeout: NO_TIMEOUT,
	});
