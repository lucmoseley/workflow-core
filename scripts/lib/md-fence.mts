export const fenceFor = (text: string): string =>
	"`".repeat(
		Math.max(3, ...(text.match(/`+/g) ?? []).map((r) => r.length + 1)),
	);

/** workflow-core#6705 */
export function inlineOrFenced(opener: string, text: string): string {
	if (!/[\r\n]/.test(text.trimEnd()) && !text.includes("\\\n"))
		return `${opener}${text}`;
	const fence = fenceFor(text);
	return `${opener.trimEnd()}\n${fence}\n${text}\n${fence}`;
}
