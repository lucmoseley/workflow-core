const fs = require("node:fs");
const { seatConfigJsonsNewestFirst } = require("./config-dir.js");
const { asObject } = require("./json-shape.mts");

/**
 * @param {import("./config-dir.js").ConfigDirValue} seat
 * @returns {string|null}
 */
function readSeatAccount(seat) {
	for (const file of seatConfigJsonsNewestFirst(seat)) {
		const email = accountIn(file);
		if (email !== null) return email;
	}
	return null;
}

/** @param {string} file @returns {string|null} */
function accountIn(file) {
	try {
		const parsed = asObject(JSON.parse(fs.readFileSync(file, "utf8")));
		const email = asObject(parsed?.oauthAccount)?.emailAddress;
		return typeof email === "string" ? email : null;
	} catch {
		return null;
	}
}

module.exports = { readSeatAccount };
