const fs = require("node:fs");
const path = require("node:path");
const { asObject } = require("./json-shape.mts");

/**
 * @param {string} seat
 * @param {string} dir
 */
function isUntrusted(seat, dir) {
	/** @type {unknown} */
	let seatConfig;
	try {
		seatConfig = JSON.parse(
			fs.readFileSync(path.join(seat, ".claude.json"), "utf8"),
		);
	} catch {
		return false;
	}
	const projects = asObject(asObject(seatConfig)?.projects);
	if (projects === null) return false;
	const isTrusted = (/** @type {string} */ from) => {
		for (let at = from; ; at = path.dirname(at)) {
			if (asObject(projects[at])?.hasTrustDialogAccepted === true) return true;
			if (path.dirname(at) === at) return false;
		}
	};
	const resolved = path.resolve(dir);
	const real = fs.existsSync(resolved) ? fs.realpathSync(resolved) : resolved;
	return !isTrusted(resolved) && !isTrusted(real);
}

module.exports = { isUntrusted };
