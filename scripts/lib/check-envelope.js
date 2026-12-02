const { asObject } = require("./json-shape.mts");

/**
 * @param {string} out
 * @returns {Record<string, unknown> | null}
 */
function parseEnvelope(out) {
	const start = out.indexOf("{");
	if (start === -1) return null;
	try {
		return asObject(JSON.parse(out.slice(start)));
	} catch {
		return null;
	}
}

module.exports = { parseEnvelope };
