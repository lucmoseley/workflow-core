const { readComment } = require("./gh-call-acts.js");
const { deny, walkVerdict } = require("./guard-verdict.js");
const { ghRuns, parseCommand } = require("./shell-parse.js");

/**
 * @typedef {object} ReviewCommentPorts
 * @property {string} home
 * @property {(path: string) => string|undefined} readFile
 * @typedef {import("./kit-context.js").KitContext & ReviewCommentPorts} ReviewCommentContext
 */

/**
 * @param {string} command
 * @param {ReviewCommentContext} ctx
 * @returns {import("./guard-entry.js").Decision | null}
 */
function decide(command, ctx) {
	const parsed = parseCommand(command);
	return (
		walkVerdict(
			parsed,
			(cmd) => {
				for (const run of ghRuns(cmd))
					judgeComment(run, { command, spans: cmd.spans }, ctx);
			},
			{
				...ctx,
				judged: (cmd) =>
					ghRuns(cmd).some(
						(run) =>
							postedComment(run, { command, spans: cmd.spans }, ctx) !== null,
					),
			},
		) ?? null
	);
}

/**
 * @param {import("./shell-parse.js").GhRun} run
 * @param {{ command: string, spans: string[] }} at
 * @param {ReviewCommentContext} ctx
 */
function postedComment({ gh, cwd }, { command, spans }, ctx) {
	const call = readComment(gh, {
		spans,
		subject: command,
		cwd,
		home: ctx.home,
		readFile: ctx.readFile,
	});
	return !call || call.noPost || !call.body.given ? null : call;
}

/**
 * @param {import("./shell-parse.js").GhRun} run
 * @param {{ command: string, spans: string[] }} at
 * @param {ReviewCommentContext} ctx
 */
function judgeComment(run, at, ctx) {
	const call = postedComment(run, at, ctx);
	if (!call) return;
	const { segment } = run;
	const { spans } = at;
	if (call.body.fault || call.body.hidden) {
		ctx.log(
			`${call.body.fault || "body hidden"} — review comment's TICKETED lines unchecked`,
		);
		return;
	}
	const { ticketedRefusal } = require("./ticketed-tags.js");
	const refusal = ticketedRefusal(call.body.text);
	if (refusal)
		deny(
			ctx,
			{ segment, spans },
			`This posts a whole-spec review that tickets a finding naming no exception: @CMD@\n\n${refusal}`,
		);
}

module.exports = { field: "command", noun: "command", decide };
