const fs = require("node:fs");
const path = require("node:path");
const { NO_TIMEOUT, spawnRaw } = require("./child-spawn.js");
const { GIT_TIMEOUT_MS, execGit } = require("./git.js");

/**
 * @param {string} dir
 * @param {number} [timeout]
 * @returns {{ hook: string, executable: boolean }}
 */
function readPreCommitHook(dir, timeout = GIT_TIMEOUT_MS) {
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

/**
 * @param {string} hook
 * @param {string} dir
 * @param {NodeJS.ProcessEnv} env
 */
const runRangeHook = (hook, dir, env) =>
	spawnRaw(hook, ["--gates=range"], {
		cwd: dir,
		env,
		stdio: ["ignore", "pipe", "pipe"],
		timeout: NO_TIMEOUT,
	});

module.exports = { readPreCommitHook, runRangeHook };
