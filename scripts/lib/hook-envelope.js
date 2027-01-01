/**
 * PostToolUse has no permission: the tool has run, so a deny is its top-level
 * `decision: "block"`, which hands the reason to the session beside the result
 * (vendor hooks reference §PostToolUse decision control).
 * @param {string} event
 * @param {Record<string, unknown>} output
 */
function envelope(event, output) {
	if (event !== "PostToolUse") {
		// `systemMessage` is drawn on the user's screen and is a top-level field.
		const { systemMessage, ...specific } = output;
		return {
			...(systemMessage !== undefined && { systemMessage }),
			hookSpecificOutput: { hookEventName: event, ...specific },
		};
	}
	const { permissionDecision, permissionDecisionReason, additionalContext } =
		output;
	return {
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
