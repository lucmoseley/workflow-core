const { execGit } = require("./git.js");
const { caught } = require("./caught.js");
const { durationClock, withoutTestClocks } = require("./clock.js");
const { writeFd } = require("./write-fd.js");

// guess, workflow-core#2210
const NOTICE_MS = 5000;

class CeilingPassed extends Error {
	/**
	 * @param {string} headline
	 * @param {ErrorOptions} [options]
	 */
	constructor(headline, options) {
		super(`${headline}; nothing it found is reported.`, options);
		this.headline = headline;
	}
}

/**
 * @typedef {{ git: (args: string[], opts: import("node:child_process").ExecFileSyncOptions, what: string) => string | Buffer, msLeft: () => number }} GitCeiling
 */

/** @type {GitCeiling} */
const NO_CEILING = {
	git: (args, opts) => execGit(args, opts),
	msLeft: () => Number.POSITIVE_INFINITY,
};

/**
 * @param {object} spec
 * @param {string} spec.label
 * @param {number} spec.ms
 * @param {() => number} [spec.now]
 * @param {(line: string) => void} [spec.say]
 * @returns {GitCeiling}
 */
function buildGitCeiling({
	label,
	ms,
	now = durationClock(),
	say = (line) => writeFd(2, `${line}\n`),
}) {
	const start = now();
	const seconds = `${ms / 1000}s`;
	return {
		msLeft: () => ms - (now() - start),
		git(args, opts, what) {
			const used = now() - start;
			const left = ms - used;
			if (left <= 0)
				throw new CeilingPassed(
					`${label} passed its ${seconds} ceiling before ${what}`,
				);
			if (used >= NOTICE_MS)
				say(
					`${label}: waiting on ${what} (${Math.round(used / 1000)}s of ${seconds} used)`,
				);
			try {
				return execGit(args, {
					...opts,
					env: withoutTestClocks(opts.env ?? process.env),
					timeout: left,
					killSignal: "SIGKILL",
				});
			} catch (e) {
				if (caught(e).code === "ETIMEDOUT")
					throw new CeilingPassed(
						`${label} passed its ${seconds} ceiling waiting on ${what}, and killed it`,
						{ cause: e },
					);
				throw e;
			}
		},
	};
}

module.exports = { CeilingPassed, NO_CEILING, buildGitCeiling };
