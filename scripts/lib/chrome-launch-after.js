/**
 * @param {string} command
 * @param {{ session: string, root: string,
 *   recordAfter: (at: {root: string, sid: string, command: string}) => void }} ctx
 */
function decide(command, ctx) {
	if (ctx.session)
		ctx.recordAfter({ root: ctx.root, sid: ctx.session, command });
	return null;
}

module.exports = { field: "command", noun: "Chrome window claim", decide };
