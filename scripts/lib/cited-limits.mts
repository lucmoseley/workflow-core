import type { TreePorts } from "./guard-host-ports.js";
import { fencedLines } from "./markdown-fence.mts";
import { tableRowCells } from "./markdown-table.mts";
import type { Entry, Register } from "./rulings.mts";
import { ID_SOURCE, KEYS_REL, REGISTER_REL } from "./rulings-paths.mts";

const CITED_ID = new RegExp(
	`(?<![\\w-])(?<!#\\d+\\s+)${ID_SOURCE}(?![\\w-])`,
	"g",
);
const AS_LIMIT =
	/\b(?:Luc's|his|your|(?:the )?founder's) (?:own )?limits?\b|\bcross(?:es|ed|ing)? (?:the |a |his |Luc's )?limit\b|\bruled limit\b|\bsettled by\b|\bsettles\b/i;
const WAY_PAST =
	/\btraced to\b|\b(?:as|is|are|was) evidence\b|\b(?:Luc's|his|your|the founder's) (?:own )?words\b.*?(?:#\d|https?:\/\/)/i;
const SENTENCE_END = /(?<=[.;!?])\s+/;
const HEADER_LINE = /^[ \t]*\**(?:Rulings|Keys|Paths):/;
const TABLE_ROW = /^\s*\|/;
const CODE_SPAN = /`[^`\n]*`/g;

const sentencesOf = (line: string) =>
	(TABLE_ROW.test(line) ? tableRowCells(line) : [line]).flatMap((cell) =>
		cell.split(SENTENCE_END),
	);

function candidateIds(text: string): Set<string> {
	const lines = text.split("\n");
	const fenced = fencedLines(lines);
	const ids = new Set<string>();
	lines.forEach((raw, i) => {
		if (fenced[i] || HEADER_LINE.test(raw)) return;
		for (const sentence of sentencesOf(raw.replace(CODE_SPAN, ""))) {
			if (!AS_LIMIT.test(sentence) || WAY_PAST.test(sentence)) continue;
			for (const m of sentence.matchAll(CITED_ID)) ids.add(m[0]);
		}
	});
	return ids;
}

const isUnsourced = (e: Entry | undefined): e is Entry =>
	e?.kind === "delegated" || e?.wordsKind === "accepted-option";

// #8019
export function citedLimitRefusal(
	text: string,
	readRegister: () => Register,
): string | null {
	const ids = candidateIds(text);
	if (ids.size === 0) return null;
	const { entries } = readRegister();
	const unsourced = [...ids]
		.map((id) => entries.find((e) => e.id === id))
		.filter(isUnsourced);
	if (unsourced.length === 0) return null;
	const listed = unsourced
		.map((e) => `  - ${e.id} — ${e.statement}`)
		.join("\n");
	return `a rulings-register entry cited as Luc's limit or as settled, though it records an agent's decision or a recommendation he accepted (delegated, or wordsKind accepted-option), which is no source (R7738-584):
${listed}
In each sentence citing one, either name what it rests on — \`traced to <a published source, or Luc's own words and where he said them>\` — or call it evidence and weigh it on its reasons. Where it is neither, it is not his limit: drop the citation or put the value to him.`;
}

interface DenialPorts {
	tree: () => TreePorts;
	parse: (registerText: string, keysText: string) => Register;
	log: (what: string) => void;
}

function textAt(tree: TreePorts, rel: string, log: DenialPorts["log"]) {
	const got = tree.read(rel);
	if (got.state === "unreadable")
		log(`${rel} could not be read (${got.message}) — cited rulings unchecked`);
	return got.state === "read" ? got.data : "";
}

export function citedLimitDenial(
	text: string,
	{ tree, parse, log }: DenialPorts,
): string | null {
	const refusal = citedLimitRefusal(text, () => {
		const at = tree();
		return parse(textAt(at, REGISTER_REL, log), textAt(at, KEYS_REL, log));
	});
	return (
		refusal &&
		`This posts a comment citing a ruling as Luc's limit or as settled: @CMD@\n\nThe comment carries ${refusal}`
	);
}
