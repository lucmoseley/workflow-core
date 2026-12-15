import { parseCitations } from "./cited-issues.js";
import type { TreePorts } from "./guard-host-ports.js";
import { fencedLines } from "./markdown-fence.mts";
import { tableRowCells } from "./markdown-table.mts";
import { requiredGroup } from "./regex-group.mts";
import type { Entry, Register } from "./rulings.mts";
import { ID_SOURCE, KEYS_REL, REGISTER_REL } from "./rulings-paths.mts";

const CITED_ID = new RegExp(
	`(?<![\\w-])(?<!#\\d+\\s+)${ID_SOURCE}(?![\\w-])`,
	"g",
);
const LIMIT_NOUN = String.raw`\b(?:Luc's|his|your|(?:the )?founder's) (?:own )?limits?\b|\bcross(?:es|ed|ing)? (?:the |a |his |Luc's )?limit\b|\bruled limit\b`;
const AS_LIMIT = new RegExp(
	String.raw`${LIMIT_NOUN}|\bsettled by\b|\bsettles\b`,
	"i",
);
// measured, #8027: bare "settles" beside an issue number was said of code or a merge in 6 of 6 hits
const AS_ISSUE_LIMIT = new RegExp(
	String.raw`${LIMIT_NOUN}|\bsettled by\b(?! (?:keeping|taking|merging)\b)`,
	"i",
);
const QUOTED = /"[^"\n]*"|“[^“”\n]*”/g;
const WAY_PAST =
	/\btraced to\b|\b(?:as|is|are|was) evidence\b|\b(?:Luc's|his|your|the founder's) (?:own )?words\b.*?(?:#\d|https?:\/\/)/i;
const SENTENCE_END = /(?<=[.;!?])\s+/;
const HEADER_LINE = /^[ \t]*\**(?:Rulings|Keys|Paths):/;
const TABLE_ROW = /^\s*\|/;
const CODE_SPAN = /`[^`\n]*`/g;
const QUESTION_LIST = String.raw`Q[1-9]\d*(?:\s*(?:,|and|or|\/)\s*Q[1-9]\d*)*`;
const AFTER_CITATION = new RegExp(
	String.raw`^\s+(?:(body)(?![\w-])|(${QUESTION_LIST})\b)`,
);
const SOURCE_REF =
	/(?<![\w.-])([\w.-]+)#([1-9]\d*)|github\.com\/[^/\s]+\/([^/\s]+)\/issues\/([1-9]\d*)/;
const QUESTION = /\bQ([1-9]\d*)\b/g;

const sentencesOf = (line: string) =>
	(TABLE_ROW.test(line) ? tableRowCells(line) : [line]).flatMap((cell) =>
		cell.split(SENTENCE_END),
	);

const questionsIn = (text: string) =>
	new Set(
		[...text.matchAll(QUESTION)].map((m) =>
			Number(requiredGroup(m, 1, QUESTION)),
		),
	);

interface IssueCitation {
	repo: string | null;
	issue: number;
	questions: Set<number>;
	label: string;
}

const issueCitations = (sentence: string): IssueCitation[] =>
	parseCitations(sentence).flatMap(({ n, end, qualifier }) => {
		const after = AFTER_CITATION.exec(sentence.slice(end));
		if (after?.[1]) return [];
		const repo = qualifier?.split("/").at(-1) ?? null;
		return [
			{
				repo,
				issue: n,
				questions: questionsIn(after?.[2] ?? ""),
				label: `${qualifier ?? ""}#${n}${after?.[2] ? ` ${after[2]}` : ""}`,
			},
		];
	});

interface Candidate {
	sentence: string;
	byId: boolean;
	issues: IssueCitation[];
}

function candidates(text: string): Candidate[] {
	const lines = text.split("\n");
	const fenced = fencedLines(lines);
	return lines.flatMap((raw, i) =>
		fenced[i] || HEADER_LINE.test(raw)
			? []
			: sentencesOf(raw.replace(CODE_SPAN, "").replace(QUOTED, ""))
					.filter((sentence) => !WAY_PAST.test(sentence))
					.map((sentence) => ({
						sentence,
						byId: AS_LIMIT.test(sentence) && sentence.search(CITED_ID) !== -1,
						issues: AS_ISSUE_LIMIT.test(sentence)
							? issueCitations(sentence)
							: [],
					}))
					.filter((c) => c.byId || c.issues.length > 0),
	);
}

interface Ruled {
	entry: Entry;
	repo: string | null;
	issue: number | null;
	questions: Set<number>;
}

function ruledOf(entry: Entry): Ruled {
	const ref = SOURCE_REF.exec(entry.source);
	const issue = ref?.[2] ?? ref?.[4];
	return {
		entry,
		repo: ref?.[1] ?? ref?.[3] ?? null,
		issue: issue ? Number(issue) : null,
		questions: questionsIn(entry.source.split(/https?:\/\//)[0] ?? ""),
	};
}

const isUnsourced = (e: Entry) =>
	e.kind === "delegated" || e.wordsKind === "accepted-option";

const idList = (es: Entry[]) => es.map((e) => e.id).join(", ");

function ruledAt(ruled: Ruled[], citation: IssueCitation): Entry[] {
	const onIssue = ruled.filter(
		(r) =>
			r.issue === citation.issue &&
			(citation.repo === null || r.repo === citation.repo) &&
			r.entry.status === "in-force",
	);
	const anyAsked = onIssue.some((r) => r.questions.size > 0);
	const at =
		citation.questions.size === 0 || !anyAsked
			? onIssue
			: onIssue.filter((r) =>
					[...r.questions].some((q) => citation.questions.has(q)),
				);
	return at.map((r) => r.entry);
}

function issueFinding(label: string, at: Entry[]): string | null {
	const unsourced = at.filter(isUnsourced);
	if (unsourced.length === 0) return null;
	if (unsourced.length === at.length)
		return `  - ${label} — every entry ruled there is delegated or accepted-option: ${idList(unsourced)}`;
	return `  - ${label} — his words (${idList(at.filter((e) => !isUnsourced(e)))}) sit beside accepted advice (${idList(unsourced)}), so the citation cannot say which the limit rests on: cite that entry by its id`;
}

function issueFindings(
	issues: IssueCitation[],
	ruled: Ruled[],
	cited: Entry[],
	findings: Map<string, string>,
): void {
	for (const citation of issues) {
		if (findings.has(citation.label)) continue;
		const at = ruledAt(ruled, citation);
		if (at.some((e) => cited.includes(e))) continue;
		const finding = issueFinding(citation.label, at);
		if (finding) findings.set(citation.label, finding);
	}
}

export function citedLimitRefusal(
	text: string,
	readRegister: () => Register,
): string | null {
	const found = candidates(text);
	if (found.length === 0) return null;
	const { entries } = readRegister();
	const entryById = new Map(entries.map((e) => [e.id, e]));
	const ruled = entries.map(ruledOf);
	const findings = new Map<string, string>();
	for (const { sentence, byId, issues } of found) {
		const cited = [...sentence.matchAll(CITED_ID)].flatMap(
			(m) => entryById.get(m[0]) ?? [],
		);
		if (byId)
			for (const e of cited.filter(isUnsourced))
				findings.set(e.id, `  - ${e.id} — ${e.statement}`);
		issueFindings(issues, ruled, cited, findings);
	}
	if (findings.size === 0) return null;
	return `a ruling cited as Luc's limit or as settled, by its rulings-register id or by the issue it was ruled on, though it records an agent's decision or a recommendation he accepted (delegated, or wordsKind accepted-option), which is no source (R7738-584):
${[...findings.values()].join("\n")}
In each sentence citing one, either name what it rests on — \`traced to <a published source, or Luc's own words and where he said them>\` — or say it \`is evidence\` and weigh it on its reasons. Where it is neither, drop the citation or put the value to him.`;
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
		refusal && `This posts a comment: @CMD@\n\nThe comment carries ${refusal}`
	);
}
