const { CLEARED, STILL_FAILING } = require("./suite-output.js");

/** @param {readonly string[]} files */
const buildFileList = (files) => (files.length > 0 ? files.join(", ") : "none");

/** @param {readonly string[]} files */
const buildRerunLine = (files) =>
	`retry-failed-files: re-running ${files.length} failed file(s) once: ${files.join(", ")}\n`;

/**
 * @param {readonly string[]} cleared
 * @param {readonly string[]} still
 */
const buildRetryLines = (cleared, still) =>
	`${CLEARED} ${buildFileList(cleared)}\n${STILL_FAILING} ${buildFileList(still)}\n`;

module.exports = { buildRerunLine, buildRetryLines };
