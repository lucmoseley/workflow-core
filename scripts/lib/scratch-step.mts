import { fencedLines, fenceRun } from "./markdown-fence.mts";
import { parseCodeBodies, parsePastes } from "./paste-parse.mts";
import { readRuleTextOr } from "./rule-text.js";
import { isSweptPath } from "./scratch-sweep.js";

const STEP = "(?:the )?founder(?:'s)? steps?";
const LABEL_TAIL = String.raw`(?:[\s*_\d]|\([^)\n]*\))*:`;
const STEP_LABEL = new RegExp(String.raw`^[\W\d]*${STEP}${LABEL_TAIL}`, "i");
const OUTSIDE_LABEL = new RegExp(
	String.raw`^[\W\d]*outside claude code${LABEL_TAIL}`,
	"i",
);
const STEP_HEADING = new RegExp(
	String.raw`^#{1,6}\s+(?:\d+[.)]\s+)?${STEP}[\s\d:]*$`,
	"i",
);
const HEADING = /^#{1,6}\s/;
const CLOSE_WHEN = /^[\W\d]*close when\b/i;
const LIST_ITEM = /^\s*(?:[-*+]|\d{1,9}[.)])\s|^\s+\S/;
const WORD =
	/(>>?\s*|\btee\s+(?:-a\s+)?|(?<=\s)(?:-o|--out[\w-]*)(?:\s+|=))?(["']?)([^\s"'`<>|;&()=]+)\2/g;
const SCRATCH_DIR = ".claude/tmp/";
const VALUE_IN_A_SCRIPT = /(?:[(,:[{+]|\s=)\s*$/;

function labelledSection(lines: string[], fenced: boolean[], at: number) {
	const section = [lines[at] ?? ""];
	let afterBlank = false;
	for (let i = at + 1; i < lines.length; i++) {
		const next = lines[i] ?? "";
		const blank = next.trim() === "";
		if (!fenced[i] && !blank && afterBlank && !LIST_ITEM.test(next)) break;
		section.push(next);
		afterBlank = blank && !fenced[i];
	}
	return section;
}

function sectionUntil(
	end: RegExp,
	lines: string[],
	fenced: boolean[],
	at: number,
) {
	const stop = lines.findIndex((l, i) => i > at && !fenced[i] && end.test(l));
	return lines.slice(at, stop === -1 ? undefined : stop);
}

function withoutProse(lines: string[]): string[] {
	const fenced = fencedLines(lines);
	return lines.filter((l, i) => fenced[i] || fenceRun(l) || LIST_ITEM.test(l));
}

function stepSections(lines: string[]): string[] {
	const fenced = fencedLines(lines);
	return lines.flatMap((line, at) => {
		if (fenced[at]) return [];
		if (STEP_HEADING.test(line))
			return sectionUntil(HEADING, lines, fenced, at).join("\n");
		if (OUTSIDE_LABEL.test(line))
			return [
				labelledSection(lines, fenced, at).join("\n"),
				withoutProse(sectionUntil(CLOSE_WHEN, lines, fenced, at)).join("\n"),
			];
		return STEP_LABEL.test(line)
			? labelledSection(lines, fenced, at).join("\n")
			: [];
	});
}

function sweptFilesOf(command: string): string[] {
	const written = new Set<string>();
	const needed: string[] = [];
	for (const m of command.matchAll(WORD)) {
		const [, write, , file = ""] = m;
		const at = file.indexOf(SCRATCH_DIR);
		if (at === -1) continue;
		const rel = file.slice(at + SCRATCH_DIR.length);
		if (write) written.add(file);
		else if (
			isSweptPath(rel) &&
			!written.has(file) &&
			!VALUE_IN_A_SCRIPT.test(command.slice(0, m.index))
		)
			needed.push(file);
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
		...stepSections(lines).flatMap(parseCodeBodies).filter(isCommand),
	];
	return [...new Set(commands.flatMap(sweptFilesOf))];
}

export function scratchStepRefusal(text: string, before = ""): string | null {
	if (!text.includes(SCRATCH_DIR)) return null;
	const known = new Set(sweptStepFiles(before));
	const files = sweptStepFiles(text).filter((f) => !known.has(f));
	if (files.length === 0) return null;
	return `a founder step that needs a file the scratch sweep deletes (R8276-2):
${files.map((f) => `  - ${f}`).join("\n")}
${readRuleTextOr(
	"scratch-step",
	"Put the file's full text in the ticket, in a fenced block, and give a step that runs from that text",
	"scratch-step",
)}
Where this only reports on the file, drop the \`!\` and the step label, or quote the old step in a \`>\` blockquote.`;
}
