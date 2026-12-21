import { MIRRORED_FILE, mirroredBytes } from "./machine-mirrored-rules.js";
import { fencedLines } from "./markdown-fence.mts";

// workflow-core#8208
const OWN_LINE_COMMENT = /^ {0,3}<!--.*-->\s*$/;

function deliveredText(text: string): string {
	const lines = text.split("\n");
	const fenced = fencedLines(lines);
	return lines
		.filter((line, i) => fenced[i] || !OWN_LINE_COMMENT.test(line))
		.join("\n");
}

export function pooledSize(
	rel: string,
	text: string,
	style: string | null,
): { pooled: number; mirrored: number } {
	const delivered = rel === style ? text : deliveredText(text);
	const mirrored = rel === MIRRORED_FILE ? mirroredBytes(delivered) : 0;
	return { pooled: Buffer.byteLength(delivered) - mirrored, mirrored };
}
