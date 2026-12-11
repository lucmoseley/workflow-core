/**
 * @param {string} marker
 * @param {string} value
 * @param {string} [flags]
 * @param {string} [lead]
 */
const buildLineRe = (marker, value, flags = "m", lead = "") =>
	// Four spaces of indent make a code block: https://spec.commonmark.org/0.31.2/#indented-code-blocks
	new RegExp(`^[ \\t]{0,3}${lead}\\*\\*${marker}:\\*\\*[ \\t]*${value}`, flags);

/**
 * @param {string} comment
 * @param {string} marker
 * @param {string} value
 */
const hasLine = (comment, marker, value) =>
	buildLineRe(marker, value).test(comment);

module.exports = { hasLine, buildLineRe };
