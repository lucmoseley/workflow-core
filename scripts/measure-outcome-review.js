#!/usr/bin/env node

const path = require("node:path");
const { scriptPath } = require("./lib/script-path.js");
const { flagValue, parseOrExit } = require("./lib/cli-args");
const { writeFd } = require("./lib/write-fd.js");
const { caught } = require("./lib/caught.js");
const { now: clockNow } = require("./lib/check");
const { gh } = require("./lib/gh");
const { hostRoot } = require("./lib/host-root");
const { configDirs } = require("./lib/arbiter-store");
const { requireKey } = require("./lib/workflow-core-config");
const { RUN_RECORD } = require("./lib/retro-record");
const {
	buildBaselineText,
	buildText,
	filingBaseline,
	review,
} = require("./lib/outcome-review.mts");

const USAGE = `usage: node ${scriptPath("measure-outcome-review.js")} [--now <iso>] [--json] [--root <dir>] [--config-dir <dir>]...
       node ${scriptPath("measure-outcome-review.js")} --baseline <signature file> --filed-at <iso> [--json] [--root <dir>] [--config-dir <dir>]...
  --now         the reading instant (default: WFC_NOW, else the clock)
  --baseline    a finding's signature file: print its baseline at filing
  --filed-at    with --baseline, when the finding was filed
  --json        the report as JSON, for the retro's run line
  --root        the repo whose ${RUN_RECORD} is read, first of the repos read (default: this host)
  --config-dir  a seat to read transcripts and repos from, repeatable (default: every seat)`;

/**
 * @param {{file: string | undefined, filedAt: string | undefined,
 *   root: string, seats: string[], json: boolean}} o
 * @returns {number}
 */
function baselineMain({ file, filedAt, root, seats, json }) {
	const at = typeof filedAt === "string" ? Date.parse(filedAt) : Number.NaN;
	if (typeof file !== "string" || Number.isNaN(at)) {
		writeFd(
			2,
			`measure-outcome-review: --baseline and --filed-at go together, --filed-at an ISO time.\n${USAGE}\n`,
		);
		return 2;
	}
	const r = filingBaseline({ file, filedAt: at, root, seats });
	if ("error" in r) {
		writeFd(2, `measure-outcome-review: ${r.error}\n`);
		return 2;
	}
	const { report, code } = r;
	writeFd(
		1,
		json ? `${JSON.stringify(report, null, 2)}\n` : buildBaselineText(report),
	);
	return code;
}

/**
 * @param {{now: string | undefined, root: string, seats: string[],
 *   json: boolean}} o
 * @returns {number}
 */
function reviewMain({ now, root, seats, json }) {
	let nowMs;
	try {
		nowMs = typeof now === "string" ? Date.parse(now) : clockNow();
	} catch (e) {
		nowMs = Number.NaN;
		writeFd(2, `measure-outcome-review: ${caught(e).message}\n`);
	}
	if (Number.isNaN(nowMs)) {
		writeFd(2, `measure-outcome-review: --now is not a date.\n${USAGE}\n`);
		return 2;
	}
	let tracker;
	try {
		tracker = requireKey("tracker", { root });
	} catch (e) {
		writeFd(2, `measure-outcome-review: ${caught(e).message}\n`);
		return 2;
	}
	const { report, code } = review({ root, seats, nowMs, tracker, run: gh });
	writeFd(1, json ? `${JSON.stringify(report, null, 2)}\n` : buildText(report));
	return code;
}

function main() {
	const { flags, lists } = parseOrExit(process.argv.slice(2), {
		usage: USAGE,
		flags: {
			"--now": "value",
			"--json": "boolean",
			"--root": "value",
			"--config-dir": "list",
			"--baseline": "value",
			"--filed-at": "value",
		},
	});
	const root = path.resolve(flagValue(flags, "--root") ?? hostRoot());
	const seats = lists["--config-dir"] ?? configDirs();
	const json = "--json" in flags;
	process.exitCode =
		"--baseline" in flags || "--filed-at" in flags
			? baselineMain({
					file: flagValue(flags, "--baseline"),
					filedAt: flagValue(flags, "--filed-at"),
					root,
					seats,
					json,
				})
			: reviewMain({ now: flagValue(flags, "--now"), root, seats, json });
}

if (require.main === module) main();
