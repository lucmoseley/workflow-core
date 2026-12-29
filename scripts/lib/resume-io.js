const fs = require("node:fs");
const path = require("node:path");
const { caught, readLogged } = require("./caught.js");
const { asObject } = require("./json-shape.mts");
const { carryJobFiles, readUserTurnsNaming } = require("./carry-job-files.js");
const { transcriptPath } = require("./project-slug.js");
const { claudeBin } = require("./claude-bin.js");
const { runTickChild: runChild } = require("./child-spawn.js");
const { stopOn } = require("./claude-stop.js");
const { readOverflowLookup, record } = require("./dispatch-ledger.js");
const { writeJobName } = require("./job-name.js");
const { jobDirPath, readJobRecord } = require("./job-paths.js");
const { findRunSince, readRunAsJob } = require("./headless-runs.js");
const { launch: launchHeadless } = require("./headless-sessions.js");
const { launchAuthRefusal } = require("./launch-auth.js");
const { readLostNotifications } = require("./lost-notifications.mts");
const { movePassMarkers } = require("./move-pass-markers.js");
const { moveParkedBy } = require("./parked.js");
const { buildCheckoutEnv } = require("./refill-repos.js");
const { readIssuesDesignPass } = require("./design-pass.mts");
const { findResumed } = require("./resumed-copy.js");
const { runClaude } = require("./seat-claude.js");
const { copyTranscript } = require("./seat-move.js");
const { settingsLockout } = require("./settings-lockout.js");
const { readBuildArgs } = require("./build-launch.mts");
const { readSessionName } = require("./session-name.js");
const { fileSpend, sessionSpendUsd } = require("./session-spend.js");

const SCRIPTS = path.dirname(__dirname);

/**
 * @param {(line: string) => void} log
 * @returns {import("./refill-resume.js").ResumeIo}
 */
const buildResumeIo = (log) => ({
	log,
	env: () => process.env,
	authRefusal: (launch) =>
		launchAuthRefusal({ bin: claudeBin(launch.env), ...launch, bg: true }),
	settingsLockout: (cwd) => settingsLockout(cwd, log),
	launchHeadless,
	findHeadlessRun: findRunSince,
	readRunAsJob,
	runClaude,
	readJobRecord: (seat, jobId) =>
		readLogged(log, `job ${jobId} on ${seat}`, () =>
			asObject(readJobRecord(seat, jobId)),
		),
	findResumed,
	copyTranscript,
	hasJobRecord: (seat, jobId) => fs.existsSync(jobDirPath(seat, jobId)),
	carryJobFiles: (seat, jobId, cwd) => {
		try {
			const rec = asObject(readJobRecord(seat, jobId));
			const turns =
				typeof rec?.sessionId === "string"
					? readUserTurnsNaming(
							transcriptPath(
								seat,
								typeof rec.cwd === "string" ? rec.cwd : cwd,
								rec.sessionId,
							),
							jobId,
						)
					: "";
			const intent = typeof rec?.intent === "string" ? rec.intent : "";
			const { carried } = carryJobFiles({
				text: `${intent}\n${turns}`,
				jobDir: jobDirPath(seat, jobId),
				jobId,
				checkout: cwd,
			});
			return { carried };
		} catch (e) {
			return { why: caught(e).message };
		}
	},
	lostNotifications: readLostNotifications,
	writeJobName,
	stop: stopOn,
	overflowLookup: (root) => readOverflowLookup([root]),
	recordLaunch: record,
	copySpendUsd: (file) => fileSpend(file).usd,
	sessionSpendUsd,
	sessionName: readSessionName,
	readBuildArgs: (file) =>
		readLogged(log, `start of ${file}`, () => readBuildArgs(file)) ?? [],
	moveIssueClaim: (root, n, from, to) =>
		runChild(
			process.execPath,
			[path.join(SCRIPTS, "session-arbiter.js"), "move-issue", String(n), to],
			{
				cwd: root,
				env: { ...buildCheckoutEnv(root), CLAUDE_CODE_SESSION_ID: from },
			},
		),
	movePassMarkers,
	moveParkedBy,
	designPass: (root, issues) => readIssuesDesignPass(issues, root),
});

module.exports = { buildResumeIo };
