const { performance } = require("node:perf_hooks");

const WORK_MS_LEAD = "\nwork-ms:";

/** @returns {void} */
function startWorkTimer() {
	const start = performance.now();
	process.on("exit", () => {
		process.stderr.write(WORK_MS_LEAD + (performance.now() - start));
	});
}

module.exports = { WORK_MS_LEAD, startWorkTimer };
