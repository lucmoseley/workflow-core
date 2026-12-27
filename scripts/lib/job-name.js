const fs = require("node:fs");
const { writeFileAtomic } = require("./atomic-write.js");
const { caught } = require("./caught.js");
const { asObject } = require("./json-shape.mts");
const { jobStatePath } = require("./job-paths.js");

/**
 * @param {string} seat
 * @param {string} jobId
 * @param {string} name
 * @returns {string|null}
 */
function writeJobName(seat, jobId, name) {
	const file = jobStatePath(seat, jobId);
	try {
		const rec = asObject(JSON.parse(fs.readFileSync(file, "utf8")));
		if (rec === null) throw new Error("it holds no job record");
		writeFileAtomic(
			file,
			`${JSON.stringify({ ...rec, name, nameSource: "user" }, null, 2)}\n`,
		);
		return null;
	} catch (e) {
		return `writing ${file}: ${caught(e).message}`;
	}
}

module.exports = { writeJobName };
