import { CHILD_ERROR_CHARS } from "./child-buffer.mts";

export function clipToSentence(text: string, max = CHILD_ERROR_CHARS): string {
	if (text.length <= max) return text;
	const end = text.lastIndexOf(". ", max - 1);
	return end > 0 ? text.slice(0, end + 1) : `${text.slice(0, max - 1)}…`;
}
