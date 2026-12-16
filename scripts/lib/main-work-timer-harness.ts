// #6331
const path: typeof import("node:path") = require("node:path");
const {
	startWorkTimer,
}: typeof import("./work-timer-harness.js") = require("./work-timer-harness.js");

const main = require.resolve(path.resolve(process.argv[1] ?? ""));
if (!/\.c?js$/.test(main))
	throw new Error(
		`main-work-timer-harness: ${main} is no CommonJS script, whose run a delete from require.cache lets Node start afresh`,
	);
require(main);
delete require.cache[main];
startWorkTimer();
