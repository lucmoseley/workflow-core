const { caught } = require("./caught.js");
const { scriptPath } = require("./script-path.js");

// guess, workflow-core#6140
const HEAP_CAP = "NODE_OPTIONS=--max-old-space-size=2048";

/**
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string}
 */
const vitestRunner = (env = process.env) =>
	`${HEAP_CAP} node ${scriptPath("run-vitest.js", env)}`;

/**
 * @param {Parameters<typeof import("./workflow-core-config.js").readCommandFor>[1]} opts
 * @returns {string}
 */
function nameTestCommand(opts) {
	let declared;
	try {
		declared = require("./workflow-core-config.js").readCommandFor(
			"test",
			opts,
		);
	} catch (err) {
		return `the declared test command (unknown: ${caught(err).message.replace(/\.$/, "")})`;
	}
	return `\`${declared ?? vitestRunner(opts?.env)}\``;
}

module.exports = { HEAP_CAP, nameTestCommand, vitestRunner };
