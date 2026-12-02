const { scriptPath } = require("./script-path.js");

const HEAP_CAP = "NODE_OPTIONS=--max-old-space-size=2048";

/**
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string}
 */
const vitestRunner = (env = process.env) =>
	`${HEAP_CAP} node ${scriptPath("run-vitest.js", env)}`;

module.exports = { HEAP_CAP, vitestRunner };
