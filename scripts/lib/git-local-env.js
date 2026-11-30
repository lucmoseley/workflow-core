const { execFileSync } = require("node:child_process");

/** @type {string[] | undefined} */
let names;

/** @returns {string[]} */
function gitLocalEnvVars() {
	names ??= execFileSync("git", ["rev-parse", "--local-env-vars"], {
		encoding: "utf8",
	})
		.split("\n")
		.filter(Boolean);
	return names;
}

/**
 * @param {NodeJS.ProcessEnv} env
 * @returns {NodeJS.ProcessEnv}
 */
function withoutGitLocalEnv(env) {
	const out = { ...env };
	for (const name of gitLocalEnvVars()) delete out[name];
	return out;
}

module.exports = { gitLocalEnvVars, withoutGitLocalEnv };
