const fs = require("node:fs");
const { configJsonFrom } = require("./config-dir.js");
const { asObject } = require("./json-shape.mts");

/**
 * @param {import("./config-dir.js").ConfigDirValue} seat
 * @returns {string|null}
 */
function readSeatAccount(seat) {
	try {
		const parsed = asObject(
			JSON.parse(fs.readFileSync(configJsonFrom(seat), "utf8")),
		);
		const email = asObject(parsed?.oauthAccount)?.emailAddress;
		return typeof email === "string" ? email : null;
	} catch {
		return null;
	}
}

module.exports = { readSeatAccount };
