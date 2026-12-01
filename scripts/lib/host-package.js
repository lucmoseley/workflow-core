const { hostRoot, worktreeRoot } = require("./host-root.js");
const { scriptPath } = require("./script-path.js");
const { shellQuote } = require("./sh-quote.js");

/**
 * @typedef {{ ok: true, module: any } | { ok: false, message: string }} Loaded
 */

/**
 * @param {string} name
 * @param {string} callerDir
 * @returns {Loaded}
 */
function hostPackage(name, callerDir) {
	const tree = worktreeRoot();
	let resolved;
	try {
		resolved = require.resolve(name, {
			paths: [tree, hostRoot(), callerDir],
		});
	} catch {
		return {
			ok: false,
			message: `${name} is not installed in ${tree}, so this check cannot run. Add it from a session worktree: \`npm install --ignore-scripts --save-dev --save-exact ${shellQuote(name)} --package-lock-only\`, then \`node ${shellQuote(scriptPath("session-checkout.js"))} attach\`.`,
		};
	}
	return { ok: true, module: require(resolved) };
}

module.exports = { hostPackage };
