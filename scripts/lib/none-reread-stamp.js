// #8154
const { machineMarkerPath } = require("./machine-marker.js");
const { appendRow } = require("./stale-run-record.js");

// guess, #8154: two weekly run cycles, docs/practice/monitoring-and-alerting.md
const ALARM_DAYS = 14;

/** @param {Record<string, string | undefined>} [env] */
const stampPath = (env = process.env) =>
	machineMarkerPath("none-reread-runs.jsonl", env);

/** @param {string} date @param {Record<string, string | undefined>} [env] */
const stampRun = (date, env = process.env) =>
	appendRow(stampPath(env), { date });

module.exports = { ALARM_DAYS, stampPath, stampRun };
