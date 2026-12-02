const fs = require("node:fs");
const path = require("node:path");
const { asObject } = require("./json-shape.mts");

/**
 * @param {string} seat
 * @returns {string|null}
 */
function readSeatAccount(seat) {
	try {
		const parsed = asObject(
			JSON.parse(fs.readFileSync(path.join(seat, ".claude.json"), "utf8")),
		);
		const email = asObject(parsed?.oauthAccount)?.emailAddress;
		return typeof email === "string" ? email : null;
	} catch {
		return null;
	}
}

module.exports = { readSeatAccount };
