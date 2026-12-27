const { readComment } = require("./gh-call-acts.js");
const { deny, walkVerdict } = require("./guard-verdict.js");
const { perCommand } = require("./per-command.mts");
const { ghRuns, parseCommand } = require("./shell-parse.js");

/**
 * @typedef {object} ReviewCommentPorts
 * @property {string} home
 * @property {(path: string) => string|undefined} readFile
 * @typedef {import("./kit-context.js").KitContext & ReviewCommentPorts
 *  & Pick<import("./core-contract.js").CoreContext, "tree">} ReviewCommentContext
 */

/**
 * @param {string} command
 * @param {ReviewCommentContext} ctx
 * @returns {import("./guard-entry.js").Decision | null}
 */
function decide(command, ctx) {
	const parsed = parseCommand(command, ctx.vars);
	const postedOf = perCommand(
		/** @param {import("./shell-parse.js").Command} cmd */
		(cmd) =>
			ghRuns(cmd).flatMap((run) => {
				const call = postedComment(run, { command, spans: cmd.spans }, ctx);
				return call === null ? [] : [{ run, call }];
			}),
	);
	return (
		walkVerdict(
			parsed,
			(cmd) => {
				for (const { run, call } of postedOf(cmd))
					judgeComment(run, call, cmd.spans, ctx);
			},
			{ ...ctx, judged: (cmd) => postedOf(cmd).length > 0 },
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
 * @param {NonNullable<ReturnType<typeof postedComment>>} call
 * @param {string[]} spans
 * @param {ReviewCommentContext} ctx
 */
function judgeComment(run, call, spans, ctx) {
	const { segment } = run;
	if (call.body.fault || call.body.hidden) {
		ctx.log(
			`${call.body.fault || "body hidden"} — comment's TICKETED lines, founder steps and cited rulings unchecked`,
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
	const { scratchStepRefusal } = require("./scratch-step.mts");
	const scratch = scratchStepRefusal(call.body.text);
	if (scratch)
		deny(
			ctx,
			{ segment, spans },
			`This posts a comment the founder cannot act on once the sweep runs: @CMD@\n\nIt carries ${scratch}`,
		);
	const { citedLimitDenial } = require("./cited-limits.mts");
	const cited = citedLimitDenial(call.body.text, {
		tree: () => ctx.tree(),
		parse: (register, keys) =>
			require("./rulings.mts").parseRegister(register, keys),
		log: (what) => ctx.log(what),
	});
	if (cited) deny(ctx, { segment, spans }, cited);
}

module.exports = { field: "command", noun: "command", decide };
