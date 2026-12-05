const { readText } = require("./file-read.js");
const { isBackgroundJob } = require("./job-paths.js");
const { carriesVar, typedWord } = require("./shell-words.js");
const { parseCommand, walkCommands, walkStart } = require("./shell-parse.js");
const {
	buildCallsWrapperScript,
	isSnapshotLaunch,
	suiteLaunchKind,
} = require("./suite-launch.js");
const {
	MOVED_RUN_WAIT,
	SNAPSHOT_RUN_TIMEOUT_MS,
	SUBAGENT_WAIT,
} = require("./wait-text.js");

/**
 * @typedef {import("./core-contract.js").CoreContext
 *   & import("./suite-background.js").BackgroundPorts} Ctx
 */

const TIMEOUT_ESCAPE_VAR = "WFC_TEST_TIMEOUT";

/**
 * @param {string} command
 * @param {Ctx} ctx
 */
function isOnlySnapshotLaunch(command, ctx) {
	const parsed = parseCommand(command);
	const callsWrapper = buildCallsWrapperScript({
		readAt: readText,
		isDir: ctx.isDir,
		log: ctx.log,
	});
	const callCwd = walkStart(ctx);
	let snapshot = false;
	let other = false;
	walkCommands(
		parsed,
		(cmd) => {
			for (const run of cmd.runs()) {
				const { words, wrapperWords } = run;
				/** @param {string} script */
				const runsWrapper = (script) =>
					run.dirs().some((dir) => callsWrapper(script, dir || callCwd));
				const ws = words.map((w) => typedWord(w, parsed.spans));
				const launch = suiteLaunchKind(ws, {
					runners: ctx.runners,
					isWrapperScript: runsWrapper,
				});
				if (!launch) continue;
				const own =
					isSnapshotLaunch(launch, ws) &&
					(launch.kind === "wrapper" || runsWrapper(launch.script)) &&
					!carriesVar(TIMEOUT_ESCAPE_VAR, cmd.leading, wrapperWords);
				if (own) snapshot = true;
				else other = true;
			}
		},
		ctx,
	);
	return snapshot && !other;
}

/** @param {Ctx} ctx */
function buildOverrunText(ctx) {
	if (ctx.agent) return `Then ${SUBAGENT_WAIT}`;
	const idle = isBackgroundJob(ctx.env)
		? `hold the turn on ${MOVED_RUN_WAIT}, and only for a run whose verdict chooses your next edit`
		: "end the turn with NO tool call";
	return `Then keep working on independent work, never polling; with none left, ${idle}. A run meant only to verify finished work is not run: push, and the lander's full run is the gate (\`rule:push-cadence\`).`;
}

/**
 * @param {string} command
 * @param {Ctx} ctx
 * @returns {import("./guard-entry.js").Decision | null}
 */
function decide(command, ctx) {
	const { input } = ctx;
	if (input.run_in_background === true) return null;
	const asked = input.timeout;
	if (typeof asked === "number" && asked <= SNAPSHOT_RUN_TIMEOUT_MS)
		return null;
	if (!isOnlySnapshotLaunch(command, ctx)) return null;
	const given =
		typeof asked === "number" ? `\`timeout: ${asked}\`` : "no `timeout`";
	return {
		deny: ctx.corePaths(
			`This test run reads a launch snapshot of your tree, so it runs in the foreground with the Bash tool's \`timeout: ${SNAPSHOT_RUN_TIMEOUT_MS}\`, not ${given}: past ${SNAPSHOT_RUN_TIMEOUT_MS / 1000} s it moves to the background and notifies, and your edits meanwhile cannot touch its verdict (#5716). Re-send the same command with \`timeout: ${SNAPSHOT_RUN_TIMEOUT_MS}\`. ${buildOverrunText(ctx)} A \`--full=<cause>\` or \`--queue\` run keeps \`timeout: 600000\`. Genuinely need the longer foreground wait? Prefix the command with \`${TIMEOUT_ESCAPE_VAR}=1\`.`,
		),
	};
}

module.exports = { field: "command", noun: "test launch", decide };
