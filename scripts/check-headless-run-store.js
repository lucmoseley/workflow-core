#!/usr/bin/env node

const { caught } = require("./lib/caught.js");
const { runCheck } = require("./lib/check.js");
const { readStore } = require("./lib/headless-runs.js");

/** @typedef {import("./lib/check.js").Ctx} Ctx */

/** @param {Ctx} ctx */
function run(ctx) {
	let store;
	try {
		store = readStore();
	} catch (err) {
		const { message } = caught(err);
		ctx.fail(
			"REFUSED-RUN",
			`${message}, so every reader of the store refuses: admission gives no slot until it is fixed or its run ends.`,
			{ message },
			`REFUSED-RUN\t${message}`,
		);
		return { noun: "headless run store refusal", count: 1 };
	}
	const { runs, skipped } = store;
	for (const why of skipped)
		ctx.warn(
			"MALFORMED-RUN",
			`${why}; its run has ended, so every reader of the store skips it. Fix or delete it.`,
			{ why },
			`MALFORMED-RUN\t${why}`,
		);
	if (ctx.findings.length === 0)
		return { okLine: `all ${runs.length} headless run record(s) read.` };
	return { noun: "malformed headless run record(s)", count: skipped.length };
}

const SPEC = {
	name: "headless-run-store",
	usage: "node check-headless-run-store.js [--json] [--warn]",
	run,
};

const main = () => runCheck(SPEC);

module.exports = { main };
if (require.main === module) main();
