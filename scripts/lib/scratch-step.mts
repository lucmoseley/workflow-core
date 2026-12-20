import { fencedLines } from "./markdown-fence.mts";
import { parsePastes, readCodeBodies } from "./paste-parse.js";
import { isSweptPath } from "./scratch-sweep.js";

const STEP_LABEL =
	/^[\W\d]*(?:the )?(?:founder(?:'s)? steps?|outside claude code)\b[^:\n]{0,40}:/i;
const LIST_ITEM = /^\s*(?:[-*+]|\d{1,9}[.)])\s|^\s+\S/;
const SCRATCH_PATH =
	/(>>?\s*|\btee\s+(?:-a\s+)?)?(["']?)((?:[^\s"'`<>|;&()=]*\/)?\.claude\/tmp\/([^\s"'`<>|;&()]+))\2/g;

function stepSections(lines: string[]): string[] {
	const fenced = fencedLines(lines);
	return lines.flatMap((line, at) => {
		if (fenced[at] || !STEP_LABEL.test(line)) return [];
		const section = [line];
		let afterBlank = false;
		for (let i = at + 1; i < lines.length; i++) {
			const next = lines[i] ?? "";
			const blank = next.trim() === "";
			if (!fenced[i] && !blank && afterBlank && !LIST_ITEM.test(next)) break;
			section.push(next);
			afterBlank = blank && !fenced[i];
		}
		return section.join("\n");
	});
}

function sweptFilesOf(command: string): string[] {
	const written = new Set<string>();
	const needed: string[] = [];
	for (const [, write, , file = "", rel = ""] of command.matchAll(
		SCRATCH_PATH,
	)) {
		if (write) written.add(file);
		else if (isSweptPath(rel) && !written.has(file)) needed.push(file);
	}
	return needed;
}

const isCommand = (code: string) => /\S\s+\S/.test(code.trim());

function sweptStepFiles(text: string): string[] {
	const lines = text
		.replace(/\r\n/g, "\n")
		.split("\n")
		.filter((l) => !/^\s*>/.test(l));
	const commands = [
		...parsePastes(lines.join("\n")).map((p) => p.text),
		...stepSections(lines).flatMap(readCodeBodies).filter(isCommand),
	];
	return [...new Set(commands.flatMap(sweptFilesOf))];
}

export function scratchStepRefusal(text: string, before = ""): string | null {
	if (!text.includes(".claude/tmp/")) return null;
	const known = new Set(sweptStepFiles(before));
	const files = sweptStepFiles(text).filter((f) => !known.has(f));
	if (files.length === 0) return null;
	return `a founder step that needs a file the scratch sweep deletes (R8276-2):
${files.map((f) => `  - ${f}`).join("\n")}
Put the file's full text in the ticket, in a fenced block, and give a step that runs from that text. Where this only reports on the file, drop the \`!\` and the step label, or quote the old step in a \`>\` blockquote.`;
}
