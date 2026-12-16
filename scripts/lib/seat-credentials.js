const fs = require("node:fs");
const path = require("node:path");
const { dataOrNull, readJson } = require("./file-read.js");
const { asObject } = require("./json-shape.mts");

/**
 * @param {string} seat
 * @returns {number|null}
 */
function readBlankedAt(seat) {
	const file = path.join(seat, ".credentials.json");
	const oauth = asObject(asObject(dataOrNull(readJson(file)))?.claudeAiOauth);
	const blanked =
		oauth !== null &&
		oauth.accessToken === "" &&
		oauth.refreshToken === "" &&
		typeof oauth.refreshTokenExpiresAt === "number" &&
		oauth.refreshTokenExpiresAt > 0;
	if (!blanked) return null;
	try {
		return fs.statSync(file).mtimeMs;
	} catch {
		return null;
	}
}

/** @param {number} at */
const buildBlankedText = (at) =>
	`its tokens were blanked at ${new Date(at).toISOString()}, the shape a rejected token refresh leaves`;

module.exports = { buildBlankedText, readBlankedAt };
