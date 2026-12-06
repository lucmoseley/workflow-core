const { ghRuns, parseCommand, walkCommands } = require("./shell-parse.js");

/**
 * @typedef {{ placeIssue: (payload: Record<string, unknown>) => string | null }} PlacementPorts
 */

/**
 * @param {string} subject
 * @param {import("./core-contract.js").CoreContext & PlacementPorts} ctx
 */
function decide(subject, ctx) {
	if (ctx.tool !== "Bash") return null;
	let creates = false;
	walkCommands(
		parseCommand(subject),
		(cmd) => {
			creates ||= ghRuns(cmd).some(
				({ gh }) => gh.args[0] === "issue" && gh.args[1] === "create",
			);
		},
		{ ...ctx, judged: null },
	);
	if (!creates) return null;
	const context = ctx.placeIssue({
		tool_name: "Bash",
		tool_input: ctx.input,
		tool_response: ctx.response,
		session_id: ctx.session,
		...(ctx.promptId ? { prompt_id: ctx.promptId } : {}),
	});
	return context ? { context } : null;
}

module.exports = { field: "command", noun: "new-issue placement", decide };
