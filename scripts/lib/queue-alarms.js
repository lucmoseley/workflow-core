const fs = require("node:fs");
const path = require("node:path");
const { objectsOrThrow } = require("./json-shape.mts");

const QUIET_NAME = "Landing quiet 14h";
// guess, workflow-core#3964
const QUIET_MS = 14 * 60 * 60 * 1000;

const ALARMS = /** @type {const} */ ([
	{ name: QUIET_NAME, file: "landing-quiet.yml" },
	{ name: "Queue ref waiting 2h", file: "queue-wait.yml" },
]);

// guess, workflow-core#4772; 95 of 99 and 65 of 65 listed are main's scheduled, measured, workflow-core#6399
const RUN_LIMIT = 24;

/**
 * @typedef {{databaseId: number, conclusion: string|null, createdAt: string,
 *   headSha: string}} AlarmRun
 * @typedef {{name: string, run: number, at: number, count: number}} FiringAlarm
 * @typedef {{
 *   control: Pick<import("./refill-loop.js").Control, "paused"|"lastPause">|null,
 *   launches: Pick<import("./refill-loop.js").LoopLaunch, "launchedAt">[],
 * }} LoopActivity
 */

const ALARM_RUN_FIELDS = /** @type {const} */ ({
	databaseId: "number",
	headBranch: "string",
	event: "string",
	createdAt: "string",
	headSha: "string",
	conclusion: "stringOrNull",
});

/**
 * @param {string} name
 * @param {AlarmRun[]} runs
 * @param {string} main
 * @returns {FiringAlarm|null}
 */
function firingAlarm(name, runs, main) {
	/** @type {AlarmRun[]} */
	const failed = [];
	for (const r of runs) {
		if (r.headSha !== main || r.conclusion === "success") break;
		if (r.conclusion === "failure") failed.push(r);
	}
	const newest = failed[0];
	return newest === undefined
		? null
		: {
				name,
				run: newest.databaseId,
				at: Date.parse(newest.createdAt),
				count: failed.length,
			};
}

/**
 * @param {FiringAlarm} a
 * @param {LoopActivity} loop
 */
const isQuietExplained = (a, { control, launches }) =>
	a.name === QUIET_NAME &&
	(launches.some((l) => isJustBefore(l.launchedAt, a.at)) || // ruling:R8609-1
		(control !== null &&
			(control.paused !== undefined || isInGrace(a.at, control.lastPause))));

/** @param {number} launchedAt @param {number} at */
const isJustBefore = (launchedAt, at) =>
	launchedAt <= at && at - launchedAt < QUIET_MS;

/**
 * @param {number} at
 * @param {import("./refill-loop.js").Control["lastPause"]} pause
 */
const isInGrace = (at, pause) =>
	pause !== undefined &&
	pause.at <= at &&
	at - pause.until < Math.min(QUIET_MS, pause.until - pause.at);

/**
 * @param {FiringAlarm} a
 * @param {number} now
 */
function buildAlarmLine({ name, run, at, count }, now) {
	const { formatHoursMin } = require("./queue-gauge.js");
	return `\`${name}\` failed on run ${run}, ${formatHoursMin(now - at)} ago${count > 1 ? `, ${count} failed runs since \`main\` last moved` : ""}`;
}

/**
 * @param {string} root
 * @returns {string|null}
 */
function readRemoteMain(root) {
	const { readRemoteHeads } = require("./lander-git.js");
	const ref = `refs/heads/${require("./landing-refs.js").VERIFIED_BRANCH}`;
	return readRemoteHeads(root, [ref], () => []).get(ref) ?? null;
}

/**
 * @param {string} root
 * @returns {{main: string|null, alarms: FiringAlarm[]}}
 */
function readFiringAlarms(root) {
	const present = ALARMS.filter(({ file }) =>
		fs.existsSync(path.join(root, ".github", "workflows", file)),
	);
	const main = present.length === 0 ? null : readRemoteMain(root);
	if (main === null) return { main, alarms: [] };
	const { gh } = require("./gh.js");
	const { VERIFIED_BRANCH } = require("./landing-refs.js");
	const { codeRepoArgs } = require("./workflow-core-config.js");
	const alarms = present.flatMap(({ name, file }) => {
		// workflow-core#6366
		const runs = objectsOrThrow(
			JSON.parse(
				gh(
					[
						"run",
						"list",
						"--workflow",
						file,
						"--limit",
						String(RUN_LIMIT),
						"--json",
						"databaseId,headBranch,event,conclusion,createdAt,headSha",
						...codeRepoArgs({ root }),
					],
					{ cwd: root },
				),
			),
			`${name}'s runs`,
			ALARM_RUN_FIELDS,
		).filter((r) => r.headBranch === VERIFIED_BRANCH && r.event === "schedule");
		const firing = firingAlarm(name, runs, main);
		return firing === null ? [] : [firing];
	});
	return { main, alarms };
}

const ALARM_NAMES = ALARMS.map((a) => a.name);

module.exports = {
	ALARMS,
	ALARM_NAMES,
	buildAlarmLine,
	isQuietExplained,
	readFiringAlarms,
};
