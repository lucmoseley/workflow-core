const { ignoreFailure } = require("./caught.js");

/**
 * lucmoseley/mantahostels#1253
 * @param {string} where
 * @returns {((what: unknown, detail?: string) => void) | null}
 */
function failOpenLogger(where) {
	let core;
	try {
		core = require("./arbiter-core.js");
	} catch {
		return null;
	}
	return (what, detail) =>
		ignoreFailure(() => core.logError(where, what, detail));
}

/**
 * workflow-core#6228
 * @param {string} name
 * @returns {(what: string, err: unknown) => void}
 */
function prefixedFailOpenLogger(name) {
	return (what, err) => failOpenLogger(`${name} ${what}`)?.(err);
}

module.exports = { failOpenLogger, prefixedFailOpenLogger };
