/**
 * PostToolUse has no permission: the tool has run, so a deny is its top-level
 * `decision: "block"`, which hands the reason to the session beside the result
 * (vendor hooks reference §PostToolUse decision control).
 * @param {string} event
 * @param {Record<string, unknown>} output
 */
function envelope(event, output) {
	const { systemMessage, ...specific } = output;
	const shown = systemMessage !== undefined && { systemMessage };
	if (event !== "PostToolUse")
		return {
			...shown,
			hookSpecificOutput: { hookEventName: event, ...specific },
		};
	const { permissionDecision, permissionDecisionReason, additionalContext } =
		specific;
	return {
		...shown,
		...(permissionDecision === "deny" && {
			decision: "block",
			reason: permissionDecisionReason,
		}),
		...(typeof additionalContext === "string" &&
			additionalContext !== "" && {
				hookSpecificOutput: { hookEventName: event, additionalContext },
			}),
	};
}

module.exports = { envelope };
