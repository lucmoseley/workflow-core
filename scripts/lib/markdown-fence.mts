const FENCE_OPEN = /^[ \t]*(`{3,}|~{3,})/;

export const fenceRun = (line: string): string | null =>
	FENCE_OPEN.exec(line)?.[1] ?? null;

export const isFenceClose = (open: string, line: string): boolean => {
	const close = fenceRun(line);
	return close?.startsWith(open) ?? false;
};

export function* linesOutsideFences(
	lines: string[],
): Generator<[number, string]> {
	let fence = "";
	for (const [i, line] of lines.entries()) {
		if (fence) {
			if (isFenceClose(fence, line)) fence = "";
			continue;
		}
		const open = fenceRun(line);
		if (open) fence = open;
		else yield [i, line];
	}
}

export const withoutFences = (text: string): string =>
	[...linesOutsideFences(text.split("\n"))].map(([, line]) => line).join("\n");
