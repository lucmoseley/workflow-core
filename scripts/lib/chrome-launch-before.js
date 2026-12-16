/**
 * @param {string} command
 * @param {{ session: string, root: string,
 *   recordBefore: (at: {root: string, sid: string, command: string}) => void }} ctx
 */
function decide(command, ctx) {
	if (ctx.session)
		ctx.recordBefore({ root: ctx.root, sid: ctx.session, command });
	return null;
}

module.exports = { field: "command", noun: "Chrome launch record", decide };
