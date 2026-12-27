import { readText } from "./file-read.js";
import { parseJsonl } from "./jsonl.js";

export function readJsonlRecord(
	file: string,
): Record<string, unknown>[] | null {
	const read = readText(file);
	if (read.state === "absent") return [];
	return read.state === "read" ? parseJsonl(read.data).rows : null;
}
