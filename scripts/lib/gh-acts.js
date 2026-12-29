const { sessionOf } = require("./gh-issue-ref.js");
const { postedCommentId } = require("./posted-comments.mts");
const { ghRuns, parseCommand, walkCommands } = require("./shell-parse.js");

/** @param {unknown} response */
function callOutput(response) {
	const r = /** @type {{ stdout?: unknown, stderr?: unknown }} */ (
		response ?? {}
	);
	const text = (/** @type {unknown} */ v) => (typeof v === "string" ? v : "");
	return `${text(r.stdout)}\n${text(r.stderr)}`;
}

/**
 * @param {string} subject
 * @param {import("./gh-call-acts.js").ActsContext} ctx
 * @returns {null}
 */
function decide(subject, ctx) {
	if ((ctx.tool ?? "Bash") !== "Bash") return null;
	const sessionId = sessionOf(ctx);
	if (!sessionId) return null;
	const output = callOutput(ctx.response);
	const parsed = parseCommand(subject, ctx.vars);
	const at = { subject, spans: parsed.spans, output, ctx };
	walkCommands(
		parsed,
		(cmd) => {
			for (const call of ghRuns(cmd)) {
				for (const act of require("./gh-call-acts.js").recordedActs(call, at))
					ctx.recordAct(act, sessionId);
				const id = postedCommentId(call.gh.args, parsed.spans, output);
				if (id !== null) ctx.recordComment(id);
			}
		},
		{ ...ctx, judged: null },
	);
	return null;
}

module.exports = { field: "command", noun: "gh act record", decide };
