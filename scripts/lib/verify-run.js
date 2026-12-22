const { NO_TIMEOUT, spawnOrThrow } = require("./child-spawn.js");

// workflow-core#1268 guess
const TAIL_LINES = 80;

/** @param {string | undefined} stream */
function tail(stream) {
	const lines = (stream ?? "").trimEnd().split("\n");
	if (lines.length <= TAIL_LINES) return lines.join("\n");
	const cut = lines.length - TAIL_LINES;
	return [`… ${cut} earlier lines cut`, ...lines.slice(cut)].join("\n");
}

/**
 * @param {string} command
 * @param {{cwd: string, env?: NodeJS.ProcessEnv, timeout?: number}} opts
 * @returns {{ok: true} | {ok: false, status: number|null, said: string,
 *   message: string, timedOut: boolean, suffix: string}}
 */
function runVerify(command, { cwd, env, timeout }) {
	try {
		spawnOrThrow("/bin/sh", ["-c", command], {
			cwd,
			stdio: "pipe",
			env,
			timeout: timeout ?? NO_TIMEOUT,
		});
		return { ok: true };
	} catch (err) {
		const e = /** @type {{status?: unknown, stdout?: string, stderr?: string,
				code?: string, message?: string}} */ (err);
		const timedOut = e.code === "ETIMEDOUT";
		return {
			ok: false,
			status: typeof e.status === "number" ? e.status : null,
			said: [tail(e.stdout), tail(e.stderr)].filter(Boolean).join("\n"),
			message: e.message ?? "no detail",
			timedOut,
			suffix: timedOut ? ` — killed after exceeding ${timeout}ms` : "",
		};
	}
}

module.exports = { runVerify };
