const { ISSUE_REF } = require("./exempt-markers.js");

const COMMENT_LINE = /^(?:\/\/|#)(.*)$/;
const LONE_REF = new RegExp(`^${ISSUE_REF}$`);

/**
 * @param {string} line
 * @returns {string[]|null}
 */
function parsePointerLine(line) {
	const body = COMMENT_LINE.exec(line.trim())?.[1];
	if (body === undefined) return null;
	const words = body.trim().split(/\s+/);
	return words.every((w) => LONE_REF.test(w)) ? words : [];
}

module.exports = { parsePointerLine };
