export const buildCall = (name: string, input: object) =>
	JSON.stringify({
		type: "assistant",
		message: { content: [{ type: "tool_use", name, input }] },
	});
