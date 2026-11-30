const { isGh, sessionOf } = require("./gh-issue-ref.js");
const { parseCommand, walkCommands } = require("./shell-parse.js");

/**
 * @typedef {object} ActsPorts
 * @property {Record<string, unknown>} payload
 * @property {string} envSession
 * @property {string} home
 * @property {(dir: string) => string} originUrl
 * @property {(path: string) => string | undefined} readFile
 * @property {(act: string, sessionId: string) => void} recordAct
 * @typedef {import("./kit-context.js").KitContext & ActsPorts} ActsContext
 */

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
 * @param {ActsContext} ctx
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
			// #6035
			if (!isGh(cmd.words)) return;
			const at = { subject, spans: parsed.spans, output, ctx };
			for (const act of require("./gh-call-acts.js").recordedActs(cmd, at))
				ctx.recordAct(act, sessionId);
		},
		ctx,
	);
	return null;
}

module.exports = { decide };
