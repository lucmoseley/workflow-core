const os = require("node:os");
const path = require("node:path");
const { GIT_TIMEOUT_MS, spawnGitSync } = require("./git.js");

const CONFIG_INJECTION = new Set(["GIT_CONFIG_PARAMETERS", "GIT_CONFIG_COUNT"]);

/** @type {string[] | undefined} */
let names;

/** @returns {string[]} */
function readGitLocalEnvVars() {
	if (names) return names;
	const r = spawnGitSync(["rev-parse", "--local-env-vars"], {
		cwd: path.parse(os.tmpdir()).root,
		encoding: "utf8",
		timeout: GIT_TIMEOUT_MS,
	});
	if (r.error || r.status !== 0)
		throw r.error ?? new Error(`git rev-parse --local-env-vars: ${r.stderr}`);
	names = String(r.stdout).split("\n").filter(Boolean);
	return names;
}

/**
 * @param {NodeJS.ProcessEnv} env
 * @returns {NodeJS.ProcessEnv}
 */
function withoutGitRedirects(env) {
	const out = { ...env };
	for (const name of readGitLocalEnvVars())
		if (!CONFIG_INJECTION.has(name)) delete out[name];
	return out;
}

module.exports = { readGitLocalEnvVars, withoutGitRedirects };
