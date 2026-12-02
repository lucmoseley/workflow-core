const { ignoreFailure } = require("./caught.js");

/**
 * lucmoseley/mantahostels#1253
 * @param {string} where
 * @returns {((what: unknown, detail?: string) => void) | null}
 */
function failOpenLogger(where) {
	let store;
	try {
		store = require("./arbiter-store");
	} catch {
		return null;
	}
	return (what, detail) =>
		ignoreFailure(() => store.logError(where, what, detail));
}

/**
 * #6228
 * @param {string} name
 * @returns {(what: string, err: unknown) => void}
 */
function prefixedFailOpenLogger(name) {
	return (what, err) => failOpenLogger(`${name} ${what}`)?.(err);
}

module.exports = { failOpenLogger, prefixedFailOpenLogger };
