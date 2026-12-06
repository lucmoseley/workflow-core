const { isBackgroundJob } = require("./job-paths.js");
const { readComment } = require("./gh-call-acts.js");
const { fallbackDeny } = require("./guard-verdict.js");
const { refuseOnce } = require("./refuse-once.js");
const { hasRoundMarker } = require("./round-marker.js");
const { ghRuns, parseCommand, walkCommands } = require("./shell-parse.js");

/**
 * @typedef {object} RoundHoldPorts
 * @property {string} home
 * @property {(path: string) => string|undefined} readFile
 * @property {() => boolean} isLatchWritable
 * @property {() => string[]} readHoldLines
 * @typedef {import("./kit-context.js").KitContext & RoundHoldPorts &
 *   { env: NodeJS.ProcessEnv }} RoundHoldContext
 */

/**
 * @param {string[]} holdLines
 * @param {string} issue
 * @param {RoundHoldContext} ctx
 */
function buildRefusalText(holdLines, issue, ctx) {
	const cli = ctx.scriptPath("repo-hold.js");
	return [
		"Refused once: this posts a question round to the founder, and another session may already have asked him for the same act. An act only he can do on shared state, such as repairing the shared `main`, gets one question however many sessions meet it (#3597).",
		"",
		"This checkout's repo holds:",
		...holdLines,
		"",
		"Then, by what your round asks:",
		`- A hold above names the same act: post no round. Run \`node ${cli} attach <id>\`; it prints how to end.`,
		`- No hold names it, and the act blocks work beyond your own ticket: run \`node ${cli} raise --act "<the act, in plain words>" --issue ${issue} --clear-issue ${issue}\`, then re-send this call.`,
		"- It concerns your own ticket alone: re-send this call.",
	].join("\n");
}

/**
 * @param {string} subject
 * @param {RoundHoldContext} ctx
 * @returns {{ rounds: {issue: string, body: string}[],
 *   fell: import("./shell-parse.js").RefusedCommand | null }}
 */
function readRounds(subject, ctx) {
	const parsed = parseCommand(subject);
	/** @type {{issue: string, body: string}[]} */
	const rounds = [];
	/** @param {import("./shell-parse.js").GhRun} run */
	const readCall = ({ gh, cwd }) =>
		readComment(gh, {
			spans: parsed.spans,
			subject,
			cwd,
			home: ctx.home,
			readFile: ctx.readFile,
		});
	/** @param {NonNullable<ReturnType<typeof readCall>>} call */
	const isRound = (call) =>
		call.issues[0] !== undefined &&
		!call.noPost &&
		!call.body.hidden &&
		call.body.given &&
		hasRoundMarker(call.body.text);
	const fell = walkCommands(
		parsed,
		(cmd) => {
			for (const run of ghRuns(cmd)) {
				const call = readCall(run);
				if (!call) continue;
				if (call.body.fault || call.body.hidden)
					ctx.log(`${call.body.fault || "body hidden"} — round unseen`);
				const [issue] = call.issues;
				if (issue !== undefined && isRound(call))
					rounds.push({ issue, body: call.body.text });
			}
		},
		{
			...ctx,
			judged: (cmd) =>
				ghRuns(cmd).some((run) => {
					const call = readCall(run);
					return call !== null && isRound(call);
				}),
		},
	);
	return { rounds, fell };
}

/**
 * @param {string} command
 * @param {RoundHoldContext} ctx
 * @returns {import("./guard-entry.js").Decision | null}
 */
function decide(command, ctx) {
	if (!isBackgroundJob(ctx.env)) return null;
	const { rounds, fell } = readRounds(command, ctx);
	if (fell !== null) return fallbackDeny(ctx, fell);
	const [first] = rounds;
	if (!first) return null;
	return refuseOnce(
		{
			prefix: "round-holds",
			subject: rounds.map((r) => r.body).join("\n"),
			passed: "a round posted",
			buildDeny: () => buildRefusalText(ctx.readHoldLines(), first.issue, ctx),
		},
		ctx,
	);
}

module.exports = { field: "command", noun: "command", decide };
