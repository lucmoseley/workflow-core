const { hostRoot, worktreeRoot } = require("./host-root.js");
const { scriptPath } = require("./script-path.js");
const { shellQuote } = require("./sh-quote.mts");

/**
 * @typedef {{ ok: true, module: any } | { ok: false, message: string }} Loaded
 * @typedef {{ ok: true, path: string } | { ok: false, message: string }} Resolved
 */

/**
 * @param {string} name
 * @param {string} callerDir
 * @returns {Resolved}
 */
function resolveHostPackage(name, callerDir) {
	const tree = worktreeRoot();
	try {
		return {
			ok: true,
			path: require.resolve(name, { paths: [tree, hostRoot(), callerDir] }),
		};
	} catch {
		return {
			ok: false,
			message: `${name} is not installed in ${tree}, so this check cannot run. Add it from a session worktree: \`npm install --ignore-scripts --save-dev --save-exact ${shellQuote(name)} --package-lock-only\`, then \`node ${scriptPath("session-checkout.js")} attach\`.`,
		};
	}
}

/**
 * @param {string} name
 * @param {string} callerDir
 * @returns {Loaded}
 */
function hostPackage(name, callerDir) {
	const found = resolveHostPackage(name, callerDir);
	return found.ok ? { ok: true, module: require(found.path) } : found;
}

module.exports = { hostPackage, resolveHostPackage };
