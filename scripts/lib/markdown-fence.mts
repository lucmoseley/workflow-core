const FENCE_OPEN = /^[ \t]*(`{3,}|~{3,})/;

export const fenceRun = (line: string): string | null =>
	FENCE_OPEN.exec(line)?.[1] ?? null;

export const isFenceClose = (open: string, line: string): boolean => {
	const close = fenceRun(line);
	return close?.startsWith(open) ?? false;
};

export function withoutFences(text: string): string {
	const kept: string[] = [];
	let fence = "";
	for (const line of text.split("\n")) {
		if (fence) {
			if (isFenceClose(fence, line)) fence = "";
			continue;
		}
		const open = fenceRun(line);
		if (open) fence = open;
		else kept.push(line);
	}
	return kept.join("\n");
}
