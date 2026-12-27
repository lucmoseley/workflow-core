const { NO_TIMEOUT, spawnRaw } = require("./child-spawn.js");

/**
 * @param {string} file
 * @param {string[]} args
 * @param {{env?: NodeJS.ProcessEnv}} [opts]
 */
function runCommand(file, args, opts = {}) {
	const r = spawnRaw(file, args, { env: opts.env, timeout: NO_TIMEOUT });
	const out = r.stdout.trim();
	if (r.error) return { out, error: `${file}: ${r.error.message}` };
	if (r.status !== 0)
		return {
			out,
			error: `${file} ${args.join(" ")} exited ${r.status}: ${r.stderr.trim()}`,
		};
	return { out, error: null };
}

module.exports = { runCommand };
