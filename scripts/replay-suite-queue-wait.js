#!/usr/bin/env node

const os = require("node:os");
const { scriptPath } = require("./lib/script-path.js");
const path = require("node:path");
const {
	flagValue,
	parseOrCode,
	printExit,
	usageRefusal,
} = require("./lib/cli-args");
const { now } = require("./lib/clock.js");
const { loadCeiling } = require("./lib/cpu-sample");
const { homeDir } = require("./lib/home-path.js");
const { hostRoot } = require("./lib/host-root");
const { queueExitLogPath } = require("./lib/queue-exit-log");
const { readAdopterCheckouts } = require("./lib/refill-repos.js");
const { readLogs, render, replay } = require("./lib/suite-queue-replay");
const { parseInstant, parseWindow } = require("./lib/window-arg.mts");
const { minuteLogPath } = require("./lib/windows-memory");
const { writeFd } = require("./lib/write-fd");

const USAGE = `usage: node ${scriptPath("replay-suite-queue-wait.js")} --since <time> [--until <time>] [options]
  --since, --until   the window [since, until): an RFC 3339 time with its
                     offset, a date (00:00 UTC) or <N>d; --until is the alarm's
                     reading time (default: now)
  --era <label>=<time>  split the limbs where a change to the gate landed in
                     the window, at its commit time; repeatable
  --markers <dir>    the marker stores (default: the canonical checkout's)
  --memwatch <file>  a memwatch log, local time; repeatable (default:
                     ~/memwatch-archive.log and ~/memwatch.log)
  --minute-log <file> memwatch's minute log, the windows limb's
                     (default: ~/memwatch-minute.jsonl)
  --mem-total-mb <n> MemTotal the memwatch \`used\` is taken from (default: this machine's)
  --load-ceiling <n> the load1 hold (default: this machine's)
  --cap-from <time>  model the per-session cap from this time, to read a
                     window before it landed against it (default: its commit time)
The lander run records are read from every workflow-core checkout in the home
directory.`;

const INSTANT_FORMS =
	"an RFC 3339 time with its offset or a date read as 00:00 UTC";

/**
 * @param {Parameters<typeof flagValue>[0]} flags
 * @param {Record<string, string[]>} lists
 */
function memwatchLogs(flags, lists) {
	return {
		memwatch: lists["--memwatch"] ?? [
			path.join(os.homedir(), "memwatch-archive.log"),
			path.join(os.homedir(), "memwatch.log"),
		],
		minuteLog: flagValue(flags, "--minute-log") ?? minuteLogPath(),
	};
}

/**
 * @param {string[]} specs
 * @returns {{ label: string, from: number }[] | string}
 */
function parseEras(specs) {
	const eras = [];
	for (const spec of specs) {
		const i = spec.lastIndexOf("=");
		const from = parseInstant(spec.slice(i + 1));
		if (i < 1 || from === null)
			return `--era takes <label>=<time>, the time ${INSTANT_FORMS}: ${spec}`;
		eras.push({ label: spec.slice(0, i), from });
	}
	return eras;
}

/** @returns {0 | 2} */
function main() {
	const parsed = parseOrCode(process.argv.slice(2), {
		usage: USAGE,
		flags: {
			"--since": "value",
			"--until": "value",
			"--era": "list",
			"--markers": "value",
			"--memwatch": "list",
			"--minute-log": "value",
			"--mem-total-mb": "value",
			"--load-ceiling": "value",
			"--cap-from": "value",
		},
	});
	if (typeof parsed === "number") return parsed;
	const { flags, lists } = parsed;
	const at = now();
	const sinceFlag = flagValue(flags, "--since");
	if (sinceFlag === undefined)
		return printExit(usageRefusal(USAGE, "--since is required"));
	const window = parseWindow({
		since: sinceFlag,
		until: flagValue(flags, "--until"),
		now: at,
	});
	if (typeof window === "string") return printExit(usageRefusal(USAGE, window));
	const since = window.since;
	const { until } = window;
	const eras = parseEras(lists["--era"] ?? []);
	if (typeof eras === "string") return printExit(usageRefusal(USAGE, eras));
	const given = flagValue(flags, "--markers");
	const exitLog = given ? null : queueExitLogPath(hostRoot());
	const markers = given ?? (exitLog && path.dirname(exitLog));
	if (!markers)
		return printExit(
			usageRefusal(USAGE, "git names no canonical checkout; pass --markers"),
		);
	const capGiven = flagValue(flags, "--cap-from");
	const capFrom = capGiven === undefined ? null : parseInstant(capGiven);
	if (capFrom === null && capGiven !== undefined)
		return printExit(
			usageRefusal(USAGE, `--cap-from takes ${INSTANT_FORMS}: ${capGiven}`),
		);
	const memTotal = flagValue(flags, "--mem-total-mb");
	const ceiling = flagValue(flags, "--load-ceiling");
	/** @type {import("./lib/suite-queue-replay").Window} */
	const w = {
		since,
		until,
		eras,
		memTotalMb: memTotal
			? Number(memTotal)
			: Math.floor(os.totalmem() / 1_048_576),
		loadCeiling: ceiling ? Number(ceiling) : loadCeiling(),
		...(capFrom === null ? {} : { capFrom }),
	};
	const logs = readLogs({
		markers,
		...memwatchLogs(flags, lists),
		landerRoots: readAdopterCheckouts(homeDir()).included,
		since,
		until,
	});
	writeFd(1, `${render(replay(logs, w), w)}\n`);
	return 0;
}

module.exports = { main };

if (require.main === module) process.exitCode = main();
