const { COMMENT_SPELLING, readIssueCall } = require("./gh-call-acts.js");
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
			ctx,
		) ?? null
	);
}

/**
 * @param {import("./shell-parse.js").GhRun} run
 * @param {{ command: string, spans: string[] }} at
 * @param {ReviewCommentContext} ctx
 */
function judgeComment({ gh, segment, cwd }, { command, spans }, ctx) {
	const call = readIssueCall(gh, {
		spans,
		subject: command,
		...COMMENT_SPELLING,
		cwd,
		home: ctx.home,
		readFile: ctx.readFile,
	});
	if (call?.sub !== "comment" || call.noPost || !call.body.given) return;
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
