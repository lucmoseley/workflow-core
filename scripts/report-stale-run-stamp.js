#!/usr/bin/env node

const { parseOrExit } = require("./lib/cli-args.js");
const { now } = require("./lib/clock.js");
const { scriptPath, scriptCommand } = require("./lib/script-path.js");
const { STAMP_ALARM_DAYS } = require("./lib/stale-run-plan.js");
const {
	DAY_MS,
	readNewestRow,
	recordPath,
} = require("./lib/stale-run-record.js");
const noneReread = require("./lib/none-reread-stamp.js");
const { takesLabel } = require("./lib/takes-label.js");
const { fileOrRefresh } = require("./lib/tracking-issue.js");
const { originLabel } = require("./lib/issue-origin.js");
const { buildStandaloneLine } = require("./lib/standalone-line.js");
const { writeFd } = require("./lib/write-fd.js");
const { foldHome } = require("./lib/home-path.js");

const LABEL = takesLabel("triage");
const USAGE = `usage: node ${scriptPath("report-stale-run-stamp.js")} [--dry-run]`;

/**
 * @typedef {{
 *   unit: string,
 *   name: string,
 *   script: string,
 *   ticket: string,
 *   alarmDays: number,
 *   record: () => string,
 *   title: string,
 * }} StampedRun
 */

/** @param {Omit<StampedRun, "title">} run @returns {StampedRun} */
const withTitle = (run) => ({
	...run,
	title: `The ${run.name} has not run for ${run.alarmDays} days`,
});

/** @type {StampedRun[]} */
const STAMPED_RUNS = [
	withTitle({
		unit: "stale-ticket-run",
		name: "daily stale-ticket run",
		script: "stale-ticket-run.js",
		ticket: "#5857",
		alarmDays: STAMP_ALARM_DAYS,
		record: recordPath,
	}),
	withTitle({
		unit: "none-reread",
		name: 'weekly reader of "none" ruling payments',
		script: "reread-none-rulings.mts",
		ticket: "#8142",
		alarmDays: noneReread.ALARM_DAYS,
		record: () => noneReread.stampPath(),
	}),
];

/** @param {StampedRun} run @param {number} nowMs @returns {string|null} */
function readFault(run, nowMs) {
	const file = run.record();
	const row = readNewestRow(file);
	if (row === null) return `no run is recorded in ${foldHome(file)}`;
	const days = (nowMs - Date.parse(row.date)) / DAY_MS;
	return days > run.alarmDays
		? `its newest run, ${row.date}, is ${Math.floor(days)} days old`
		: null;
}

/** @param {StampedRun} run @param {string} fault */
function buildBody(run, fault) {
	return [
		`Filed automatically by \`scripts/report-stale-run-stamp.js\`, which reads the ${run.name}'s record once a day and rewrites this body while the record is missing or stale. **Edit it by hand and the next reading silently overwrites it** — put anything you want kept in a comment.`,
		"",
		`The ${run.name} (\`scripts/${run.script}\`, ${run.ticket}) has not run: ${fault}.`,
		"",
		"## What to do",
		"",
		`Read the timer's state with \`systemctl --user status ${run.unit}.timer\` and its last run with \`journalctl --user -u ${run.unit}.service\`. Where the timer is not installed, install it with \`${scriptCommand("install-run-timer.js")} ${run.unit}\`. Close this issue once a run is recorded.`,
		"",
		buildStandaloneLine(`the ${run.name}'s timer alarm (${run.ticket}).`),
	].join("\n");
}

/** @param {StampedRun} run @param {boolean} dryRun @returns {string} */
function reportRun(run, dryRun) {
	const fault = readFault(run, now());
	if (fault === null)
		return `The ${run.name}'s record is current: nothing filed.`;
	if (dryRun)
		return `The ${run.name}: ${fault}: a filing run would file or refresh the alarm issue.`;
	const filed = fileOrRefresh({
		title: run.title,
		labels: [originLabel("repo-checks-script")],
		takes: LABEL,
		body: buildBody(run, fault),
	});
	return `The ${run.name}: ${fault}. ${filed.text}`;
}

function main() {
	const { flags } = parseOrExit(process.argv.slice(2), {
		usage: USAGE,
		flags: { "--dry-run": "boolean" },
	});
	for (const run of STAMPED_RUNS)
		writeFd(1, `${reportRun(run, flags["--dry-run"] === true)}\n`);
}

module.exports = { LABEL, STAMPED_RUNS, readFault };

if (require.main === module) main();
