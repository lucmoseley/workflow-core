const { sessionOf } = require("./gh-issue-ref.js");
const { ghRuns, parseCommand, walkCommands } = require("./shell-parse.js");

/** @param {Record<string, unknown>} payload */
function callOutput(payload) {
	const r = /** @type {{ stdout?: unknown, stderr?: unknown }} */ (
		payload.tool_response ?? {}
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
	const output = callOutput(ctx.payload);
	const parsed = parseCommand(subject);
	const at = { subject, spans: parsed.spans, output, ctx };
	walkCommands(
		parsed,
		(cmd) => {
			for (const call of ghRuns(cmd))
				for (const act of require("./gh-call-acts.js").recordedActs(call, at))
					ctx.recordAct(act, sessionId);
		},
		ctx,
	);
	return null;
}

module.exports = { decide };
