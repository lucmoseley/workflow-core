export const buildChromeCall = (sessionId?: string) => ({
	type: "assistant",
	sessionId,
	message: {
		role: "assistant",
		content: [
			{
				type: "tool_use",
				id: "toolu_1",
				name: "mcp__claude-in-chrome__tabs_context_mcp",
				input: {},
				caller: { type: "direct" },
			},
		],
	},
});

export const buildToolResultRow = (...texts: string[]) => ({
	type: "user",
	message: {
		role: "user",
		content: [
			{
				type: "tool_result",
				tool_use_id: "toolu_1",
				content: texts.map((text) => ({ type: "text", text })),
			},
		],
	},
});

export const buildChromeAnswer = (...texts: string[]) => [
	buildChromeCall(),
	buildToolResultRow(...texts),
];

export const buildBashAnswer = (text: string) => [
	{
		type: "assistant",
		message: {
			role: "assistant",
			content: [{ type: "tool_use", id: "toolu_2", name: "Bash", input: {} }],
		},
	},
	{
		type: "user",
		message: {
			role: "user",
			content: [{ type: "tool_result", tool_use_id: "toolu_2", content: text }],
		},
	},
];

export const buildTabContext = (
	...tabs: [tabId: number, url: string, title?: string][]
) =>
	`\n\nTab Context:\n- Available tabs:\n${tabs.map(([id, url, title = "A page"]) => `  • tabId ${id}: "${title}" ("${url}")`).join("\n")}`;
