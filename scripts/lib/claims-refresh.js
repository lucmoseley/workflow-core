/**
 * @param {string} _command
 * @param {{ session: string, env: Record<string, string | undefined>,
 *   refreshClaims: (session: string) => void }} ctx
 */
function decide(_command, ctx) {
	const session = require("./session-id.js").fromContext(ctx);
	if (session) ctx.refreshClaims(session);
	return null;
}

module.exports = { field: "command", noun: "claim refresh", decide };
