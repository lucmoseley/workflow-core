const { scriptCommand } = require("./script-path.js");

/** @param {NodeJS.ProcessEnv} [env] @returns {string} */
const walkCommand = (env = process.env) => scriptCommand("upgrade.js", env);

module.exports = { walkCommand };
