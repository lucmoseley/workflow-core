const { fallbackDeny } = require("./guard-verdict.js");
const { isBackgroundJob } = require("./job-paths.js");
const { carriesVar, typedWord } = require("./shell-words.js");
const { parseCommand, walkCommands } = require("./shell-parse.js");
const {
	buildCallsWrapperScript,
	buildLiveReads,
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
 * @typedef {import("./shell-parse.js").WalkBase
 *   & import("./shell-parse.js").ParseEnv
 *   & Parameters<typeof buildCallsWrapperScript>[0]
 *   & Parameters<typeof buildLiveReads>[0]
 *   & Pick<Ctx, "vars" | "runners">} LaunchReads
 */

const TIMEOUT_ESCAPE_VAR = "WFC_TEST_TIMEOUT";

/**
 * @param {object} at
 * @param {import("./suite-launch.js").Launch} at.launch
 * @param {string[]} at.words
 * @param {import("./suite-launch.js").LiveReads} at.isLive
 * @param {(script: string) => boolean} at.callsWrapper
 * @param {string[]} at.leading
 * @param {import("./shell-parse.js").CommandRun} at.run
 * @param {string[]} at.spans
 */
const isTimedSnapshot = ({
	launch,
	words,
	isLive,
	callsWrapper,
	leading,
	run,
	spans,
}) =>
	isSnapshotLaunch(launch, words, isLive) &&
	(launch.queueRun !== null ||
		launch.kind === "wrapper" ||
		callsWrapper(launch.script)) &&
	!carriesVar(TIMEOUT_ESCAPE_VAR, leading, run, spans);

/**
 * @param {string} command
 * @param {LaunchReads} ctx
 * @returns {{ only: boolean, fell: import("./shell-parse.js").RefusedCommand | null }}
 */
function snapshotLaunches(command, ctx) {
	const parsed = parseCommand(command, ctx.vars);
	const wrapperCheckFor = buildCallsWrapperScript(ctx);
	const { noteExports, readsFor } = buildLiveReads(ctx, parsed.spans);
	/** @param {import("./shell-parse.js").CommandRun} run */
	const launchOf = (run) => {
		const callsWrapper = wrapperCheckFor(run);
		const ws = run.words.map((w) => typedWord(w, parsed.spans));
		const launch = suiteLaunchKind(ws, {
			runners: ctx.runners,
			isWrapperScript: callsWrapper,
		});
		return { launch, ws, callsWrapper };
	};
	let snapshot = false;
	let other = false;
	const fell = walkCommands(
		parsed,
		(cmd) => {
			for (const run of cmd.runs()) {
				const { launch, ws, callsWrapper } = launchOf(run);
				if (!launch) continue;
				const own = isTimedSnapshot({
					launch,
					words: ws,
					isLive: readsFor(run, cmd.leading),
					callsWrapper,
					leading: cmd.leading,
					run,
					spans: cmd.spans,
				});
				if (own) snapshot = true;
				else other = true;
			}
		},
		{
			...ctx,
			observe: noteExports,
			judged: (cmd) => cmd.runs().some((run) => launchOf(run).launch !== null),
		},
	);
	return { only: snapshot && !other, fell };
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
	const { only, fell } = snapshotLaunches(command, ctx);
	if (fell !== null) return fallbackDeny(ctx, fell);
	if (!only) return null;
	const given =
		typeof asked === "number" ? `\`timeout: ${asked}\`` : "no `timeout`";
	return {
		deny: ctx.corePaths(
			`This test run reads a launch snapshot of your tree, so it runs in the foreground with the Bash tool's \`timeout: ${SNAPSHOT_RUN_TIMEOUT_MS}\`, not ${given}: past ${SNAPSHOT_RUN_TIMEOUT_MS / 1000} s it moves to the background and notifies, and your edits meanwhile cannot touch its verdict (#5716). Re-send the same command with \`timeout: ${SNAPSHOT_RUN_TIMEOUT_MS}\`. ${buildOverrunText(ctx)} A \`--full=<cause>\` run keeps \`timeout: 600000\`. Genuinely need the longer foreground wait? Prefix the command with \`${TIMEOUT_ESCAPE_VAR}=1\`.`,
		),
	};
}

module.exports = {
	field: "command",
	noun: "test launch",
	decide,
	isTimedSnapshot,
	snapshotLaunches,
};
