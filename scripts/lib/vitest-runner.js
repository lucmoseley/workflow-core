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
 * @param {Parameters<typeof import("./workflow-core-config.js").readDeclaredCommand>[1]} opts
 * @returns {string}
 */
const declaredTestCommand = (opts) =>
	require("./workflow-core-config.js").readDeclaredCommand("test", opts) ??
	vitestRunner(opts?.env);

module.exports = { HEAP_CAP, declaredTestCommand, vitestRunner };
