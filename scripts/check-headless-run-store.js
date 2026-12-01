#!/usr/bin/env node

const { runCheck } = require("./lib/check.js");
const { readStore } = require("./lib/headless-runs.js");

/** @typedef {import("./lib/check.js").Ctx} Ctx */

/** @param {Ctx} ctx */
function run(ctx) {
	const { runs, skipped } = readStore();
	for (const why of skipped)
		ctx.warn(
			"UNREADABLE-RUN",
			`${why}; its run has ended, so every reader of the store skips it. Fix or delete it.`,
			{ why },
			`UNREADABLE-RUN\t${why}`,
		);
	if (ctx.findings.length === 0)
		return { okLine: `all ${runs.length} headless run record(s) read.` };
	return { noun: "headless run record(s) unreadable", count: skipped.length };
}

const SPEC = {
	name: "headless-run-store",
	usage: "node check-headless-run-store.js [--json] [--warn]",
	run,
};

const main = () => runCheck(SPEC);

module.exports = { main };
if (require.main === module) main();
