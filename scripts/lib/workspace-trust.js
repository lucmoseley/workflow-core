const fs = require("node:fs");
const path = require("node:path");
const { configJsonFrom } = require("./config-dir.js");
const { asObject } = require("./json-shape.mts");

/**
 * @param {import("./config-dir.js").ConfigDirValue} seat
 * @param {string} dir
 */
function isUntrusted(seat, dir) {
	/** @type {unknown} */
	let seatConfig;
	try {
		seatConfig = JSON.parse(fs.readFileSync(configJsonFrom(seat), "utf8"));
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
