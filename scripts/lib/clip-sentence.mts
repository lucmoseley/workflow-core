import { CHILD_ERROR_CHARS } from "./child-buffer.mts";

export function clipToSentence(text: string, max = CHILD_ERROR_CHARS): string {
	if (max < 1) return "";
	if (text.length <= max) return text;
	const head = text.slice(0, max + 1);
	const ends = [...head.matchAll(/[.!?]\s/g)]
		.map((m) => m.index + 1)
		.filter((at) => (head.slice(0, at).split("`").length - 1) % 2 === 0);
	const end = ends.at(-1);
	return end !== undefined && end >= max / 2
		? text.slice(0, end)
		: `${text.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, "")}…`;
}
