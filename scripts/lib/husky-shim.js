const path = require("node:path");
const { dataOrThrow, readText } = require("./file-read.js");

const HUSKY_LOOKUP = 's=$(dirname "$(dirname "$0")")/$n';
const OWN_LOOKUP = `t=$(git rev-parse --show-toplevel 2>/dev/null) && [ -f "$t/.husky/$n" ] && s="$t/.husky/$n" || ${HUSKY_LOOKUP}`;

/**
 * @param {string} commonDir
 * @returns {{ hooks: string, shim: string }}
 */
function shimPaths(commonDir) {
	const hooks = path.join(path.dirname(commonDir), ".husky", "_");
	return { hooks, shim: path.join(hooks, "h") };
}

/**
 * @param {string} shim
 * @returns {{ state: "absent" } | { state: "own" | "stock" | "unknown", body: string }}
 */
function readShim(shim) {
	const body = dataOrThrow(readText(shim));
	if (body === null) return { state: "absent" };
	if (body.includes(OWN_LOOKUP)) return { state: "own", body };
	return { state: body.includes(HUSKY_LOOKUP) ? "stock" : "unknown", body };
}

module.exports = { HUSKY_LOOKUP, OWN_LOOKUP, readShim, shimPaths };
