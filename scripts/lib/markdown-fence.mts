import { requiredGroup } from "./regex-group.mts";

const FENCE_LINE =
	/^[ \t]*((?:[-*+]|\d{1,9}[.)])[ \t]+)?(`{3,}(?!`)|~{3,}(?!~))(.*)$/;

function parseFence(line: string) {
	const m = FENCE_LINE.exec(line.replace(/\r$/, ""));
	if (!m) return null;
	return {
		item: m[1] !== undefined,
		run: requiredGroup(m, 2, FENCE_LINE),
		rest: requiredGroup(m, 3, FENCE_LINE),
	};
}

export const fenceOpen = (
	line: string,
): { run: string; info: string } | null => {
	const f = parseFence(line);
	return f && !(f.run.startsWith("`") && f.rest.includes("`"))
		? { run: f.run, info: f.rest.trim() }
		: null;
};

export const fenceRun = (line: string): string | null =>
	fenceOpen(line)?.run ?? null;

export const isFenceClose = (open: string, line: string): boolean => {
	const f = parseFence(line);
	return !!f && !f.item && f.run.startsWith(open) && f.rest.trim() === "";
};

function openFenceAfter(fence: string, line: string): string {
	if (!fence) return fenceRun(line) ?? "";
	return isFenceClose(fence, line) ? "" : fence;
}

export const isFencedAt = (text: string, index: number): boolean =>
	text.slice(0, index).split("\n").reduce(openFenceAfter, "") !== "";

export function fencedLines(lines: readonly string[]): boolean[] {
	let fence = "";
	return lines.map((line) => {
		const before = fence;
		fence = openFenceAfter(fence, line);
		return before !== "" || fence !== "";
	});
}

interface FenceBlock {
	start: number;
	end: number;
	closed: boolean;
}

export function fenceBlocks(lines: readonly string[]): FenceBlock[] {
	const blocks: FenceBlock[] = [];
	let fence = "";
	let start = 0;
	for (const [i, line] of lines.entries()) {
		const next = openFenceAfter(fence, line);
		if (!fence && next) start = i;
		else if (fence && !next) blocks.push({ start, end: i, closed: true });
		fence = next;
	}
	if (fence) blocks.push({ start, end: lines.length - 1, closed: false });
	return blocks;
}

export function* linesOutsideFences(
	lines: string[],
): Generator<[number, string]> {
	const fenced = fencedLines(lines);
	for (const [i, line] of lines.entries()) if (!fenced[i]) yield [i, line];
}

export const withoutFences = (text: string): string =>
	[...linesOutsideFences(text.split("\n"))].map(([, line]) => line).join("\n");
