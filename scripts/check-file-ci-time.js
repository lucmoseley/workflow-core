#!/usr/bin/env node
const { runCheck } = require("./lib/check.js");
const { readCurrentTimes } = require("./lib/current-times.mts");
const { MEDIAN_RULE, judge, judgedNothing } = require("./lib/file-ci-time.js");
const { hostRoot } = require("./lib/host-root.js");
const { TITLE: SLOW_TEST_TITLE } = require("./lib/slow-test-ticket.mts");
const { FILE_LIMIT_MS } = require("./lib/suite-ceiling.js");

/** @param {number} s */
const secs = (s) => `${Math.round(s)} s`;

const LIMIT = secs(FILE_LIMIT_MS / 1000);

/** @param {import("./lib/file-ci-time.js").Reading[]} readings */
const timesText = (readings) =>
	readings.map((r) => `${secs(r.seconds)} (run ${r.run})`).join(", ");

/** @type {import("./lib/check.js").CheckSpec} */
const SPEC = {
	name: "file-ci-time",
	usage: "node check-file-ci-time.js [--reports <dir>] [--json]",
	valueFlags: ["--reports"],
	run(/** @type {import("./lib/check.js").Ctx} */ ctx) {
		const { sweeps, shortOf } = readCurrentTimes(ctx, hostRoot()); // ruling:R8537-1
		const verdict = judge(sweeps);
		if (!verdict.judged) ctx.skip(judgedNothing(verdict.runs));
		const { over, unjudged, runs } = verdict;
		const { readings } = MEDIAN_RULE;
		const newest = `(newest runs read: ${runs.slice(0, readings).join(", ")})`;
		const short = shortOf(readings);
		const unjudgedText = `${short.length} file(s) unjudged, their current version timed in fewer than ${readings} of the ${runs.length} runs read`;
		const slowUnjudged = unjudged.filter((u) => u.overInARun);
		if (over.length === 0 && slowUnjudged.length === 0) {
			const unjudgedNote =
				short.length > 0
					? ` ${unjudgedText}, none over ${LIMIT} in a run of that version.`
					: "";
			return {
				okLine: `no test file's median CI time over the last ${readings} runs of its current version is over ${LIMIT} ${newest}.${unjudgedNote}`,
			};
		}
		if (over.length > 0)
			ctx.say(
				`FILE-CI-TIME — ${over.length} test file(s) whose median CI time over the last ${readings} runs of their current version is over ${LIMIT} ${newest}, slowest first:`,
			);
		for (const f of over) {
			ctx.fail(
				"FILE-CI-TIME-OVER",
				`${f.file}: median ${secs(f.medianSeconds)}, over ${LIMIT}.`,
				f,
				`FILE-CI-TIME-OVER\t${f.file}`,
			);
			ctx.say(
				`  ${secs(f.medianSeconds)}  ${f.file} — ${timesText(f.readings)}`,
			);
		}
		if (short.length > 0)
			ctx.say(
				`${unjudgedText}${slowUnjudged.length > 0 ? `; over ${LIMIT} in a run:` : "."}`,
			);
		for (const u of slowUnjudged) {
			ctx.warn(
				"FILE-CI-TIME-UNJUDGED",
				`${u.file}: over ${LIMIT} in a run, its current version timed in fewer than ${readings}.`,
				u,
				`FILE-CI-TIME-UNJUDGED\t${u.file}`,
			);
			ctx.say(`  ${u.file} — ${timesText(u.readings)}`);
		}
		ctx.say(
			`  Cut each by measured cost (workflow-core#4290), profiled first, under the one rolling ticket "${SLOW_TEST_TITLE}", never a ticket per file. The scheduled sweep stays red while any median is over.`, // ruling:R7738-777
		);
		return {
			noun: `file(s) over ${LIMIT}`,
			data: { over, unjudged },
		};
	},
};

module.exports = { SPEC };
if (require.main === module) runCheck(SPEC);
