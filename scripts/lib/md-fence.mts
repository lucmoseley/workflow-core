export const fenceFor = (text: string): string =>
	"`".repeat(
		Math.max(3, ...(text.match(/`+/g) ?? []).map((r) => r.length + 1)),
	);
