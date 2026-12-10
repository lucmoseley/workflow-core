const { dataOrNull, readJson: readJsonFile } = require("./file-read.js");
const { writeFileAtomic } = require("./atomic-write.js");

/**
 * @param {string} file
 * @param {(line: string) => void} log
 * @returns {unknown}
 */
function readJson(file, log) {
	const got = readJsonFile(file);
	if (got.state === "unreadable")
		log(
			`${file} is damaged (${oneLine(got.message)}); read as absent, so its defaults stand until its next write replaces it`,
		);
	return dataOrNull(got);
}

/** @param {string} message */
const oneLine = (message) =>
	message.replace(/\s+/g, (run) => (run.includes("\n") ? " " : run));

/**
 * @param {string} file
 * @param {unknown} value
 */
function writeJson(file, value) {
	writeFileAtomic(file, `${JSON.stringify(value, null, "\t")}\n`, {
		mkdir: true,
	});
}

module.exports = { oneLine, readJson, writeJson };
