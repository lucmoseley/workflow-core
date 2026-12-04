const { isGh, sessionOf } = require("./gh-issue-ref.js");
const { parseCommand, walkCommands } = require("./shell-parse.js");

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
	walkCommands(
		parsed,
		(cmd) => {
			for (const run of cmd.runs()) {
				// #6035
				if (!isGh(run.words)) continue;
				const at = { subject, spans: parsed.spans, output, ctx };
				const call = { words: run.words, cwd: run.dirs()[0] };
				for (const act of require("./gh-call-acts.js").recordedActs(call, at))
					ctx.recordAct(act, sessionId);
			}
		},
		ctx,
	);
	return null;
}

module.exports = { decide };
