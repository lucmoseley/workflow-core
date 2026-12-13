#!/usr/bin/env node

const { caught } = require("./lib/caught.js");
const { parseOrCode, flagValue } = require("./lib/cli-args.js");
const { scanAndReport } = require("./lib/pfn-scan-host.js");
const { scriptPath } = require("./lib/script-path.js");
const { writeFd } = require("./lib/write-fd.js");

const USAGE = `usage: node ${scriptPath("pfn-scan.js")} <dump> [--post <issue>]`;

/** @param {string[]} [argv] */
function main(argv = process.argv.slice(2)) {
	const parsed = parseOrCode(argv, {
		usage: USAGE,
		min: 1,
		max: 1,
		flags: { "--post": "value" },
	});
	if (typeof parsed === "number") return parsed;
	const post = flagValue(parsed.flags, "--post");
	if (post !== undefined && !/^\d+$/.test(post)) {
		writeFd(2, `--post takes an issue number: ${post}\n\n${USAGE}\n`);
		return 2;
	}
	try {
		const { report } = scanAndReport(
			parsed.positionals[0] ?? "",
			post === undefined ? undefined : Number(post),
		);
		writeFd(1, `${report}\n`);
		return 0;
	} catch (e) {
		writeFd(2, `pfn-scan: ${caught(e).message}\n`);
		return 1;
	}
}

if (require.main === module) process.exitCode = main();

module.exports = { main };
