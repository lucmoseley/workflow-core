export const buildAsk = (q: number, ...items: string[]) =>
	`❓ **Q${q}** — May page ${q} go live?\n\n**Declined:** \`site/a.html\`${
		items.length > 0 ? `\n${items.map((i) => `- ${i}`).join("\n")}` : " — none"
	}\n`;

export const buildSaid = (text: string) => ({
	type: "assistant",
	message: { content: [{ type: "text", text }] },
});

export const buildTyped = (content: string) => ({
	type: "user",
	origin: { kind: "human" },
	message: { content },
});
