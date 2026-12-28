/**
 * @param {string[]} names
 * @returns {string}
 */
function listingId(names) {
	const crypto = require("node:crypto");
	return crypto
		.createHash("sha1")
		.update([...names].sort().join("\n"))
		.digest("hex");
}

module.exports = { listingId };
