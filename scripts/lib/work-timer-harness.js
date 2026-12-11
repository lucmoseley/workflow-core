const { performance } = require("node:perf_hooks");
const { writeFd } = require("./write-fd.js");

const WORK_MS_LEAD = "\nwork-ms:";

/** @returns {void} */
function startWorkTimer() {
	const start = performance.now();
	process.on("exit", () => {
		writeFd(2, WORK_MS_LEAD + (performance.now() - start));
	});
}

module.exports = { WORK_MS_LEAD, startWorkTimer };
