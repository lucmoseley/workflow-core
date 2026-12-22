import {
	citedIds,
	DECLINES_REL,
	type DeclineRow,
	isOpen,
	openRowsUnder,
} from "./declines.mts";
import { buildLineRe } from "./marker-line.js";
import { splitQuestions } from "./round-marker.js";
import { scriptPath } from "./script-path.js";

// #8382
const ARTEFACT = String.raw`\b(?:render(?:s|ed|ing)?|pages?|screenshots?|pictures?|previews?|artefacts?|artifacts?|mock-?ups?|designs?|sites?|shells?|drawings?|videos?|crops?|sheets?|prototypes?)\b(?!-)`;
const ASK_VERB = String.raw`\b(?:approv(?:e|es|ed|ing)|accept(?:s|ed|ing)?|publish(?:es|ed|ing)?|ship(?:s|ped|ping)?|release(?:s|d)?|sign(?:s|ed|ing)?[\s-]?off(?:\s+on)?)\b`;
const APPROVAL_WORDING = [
	/\bgo(?:es|ing)?\s+live\b/i,
	new RegExp(`${ASK_VERB}[^\\n]*?${ARTEFACT}`, "i"),
	new RegExp(`${ARTEFACT}[^\\n]*?${ASK_VERB}`, "i"),
	/\bas (?:rendered|pictured)\b/i,
	/\blooks? right\b/i,
];

const DECLINED_LINE = buildLineRe("Declined", "(.*)$", "", "(?:[-*+]\\s+)?");
const LIST_ITEM = /^\s{0,3}[-*+]\s+(\S.*)$/;
const CODE_SPAN = /`([^`\n]+)`/g;
const URL = /https?:\/\/\S+/g;
const NONE = /^[\s\W]*none[\s\W]*$/i;
const HAS_REASON = /\S\s*(?:—|–|:|\s-\s|\bbecause\b)\s*\S/;
// guess, #8393: enough of a reasonless line to find it in the question
const QUOTED_CHARS = 60;

const SHAPE =
	"`**Declined:** `<artefact path>` — none`, or `**Declined:** `<artefact path>`` " +
	"followed by one `- <finding>: <reason>` line per finding, a finding with a " +
	"register row opening on its id, `D<ticket>-<n>`";

export interface DeclineEvidence {
	rows: DeclineRow[];
	claimed: number[];
}

function approvalPhrase(lines: string[]): string | undefined {
	const asked = (lines[0] ?? "").replace(CODE_SPAN, " ").replace(URL, " ");
	return APPROVAL_WORDING.map((re) => asked.match(re)?.[0]).find(
		(phrase) => phrase !== undefined,
	);
}

function readDeclinedBlock(
	lines: string[],
): { paths: string[]; none: boolean; items: string[]; text: string } | null {
	const at = lines.findIndex((l) => DECLINED_LINE.test(l));
	if (at < 0) return null;
	const head = lines[at]?.match(DECLINED_LINE)?.[1] ?? "";
	const paths = [...head.matchAll(CODE_SPAN)].map((m) => m[1] ?? "");
	const rest = head.replace(CODE_SPAN, " ").replace(/^[\s,;—–-]+/, "");
	const none = NONE.test(rest) && /none/i.test(rest);
	const items: string[] = [];
	if (!none && rest.replace(/[\s\W]/g, "")) items.push(rest.trim());
	const after = lines.slice(at + 1);
	const first = after.findIndex((l) => l.trim() !== "");
	for (const line of first < 0 ? [] : after.slice(first)) {
		const m = line.match(LIST_ITEM);
		if (!m) break;
		items.push(m[1] ?? "");
	}
	return { paths, none, items, text: [head, ...items].join("\n") };
}

function blockDefects(
	block: { number: string; lines: string[] },
	phrase: string,
	evidence: DeclineEvidence,
): string[] {
	const declined = readDeclinedBlock(block.lines);
	if (!declined)
		return [
			`asks for an approval (“${phrase}”) and carries no \`**Declined:**\` block`,
		];
	const defects: string[] = [];
	if (!declined.none && declined.items.length === 0)
		defects.push(
			"its `**Declined:**` block neither says `none` nor lists a finding",
		);
	if (declined.paths.length === 0)
		defects.push(
			"its `**Declined:**` line names no artefact path in backticks",
		);
	const reasonless = declined.items.filter(
		(i) => !HAS_REASON.test(i.replace(URL, " ")),
	);
	if (reasonless.length > 0)
		defects.push(
			`its \`**Declined:**\` line(s) ${reasonless.map((i) => `“${i.slice(0, QUOTED_CHARS)}”`).join(", ")} give no reason`,
		);
	const cited = citedIds(declined.text);
	const missing = openRowsUnder(evidence.rows, declined.paths).filter(
		(r) => !cited.has(r.id),
	);
	if (missing.length > 0)
		defects.push(
			`${declined.none ? "its block says `none`, yet" : "its block leaves out"} ` +
				`the open row(s) ${DECLINES_REL} holds on its paths: ` +
				missing.map((r) => `${r.id} (${r.finding})`).join("; "),
		);
	return defects;
}

export function declinedBlockReason(
	message: string,
	readEvidence: () => DeclineEvidence,
): string {
	const blocks = splitQuestions(message);
	const asking = blocks.flatMap((block) => {
		const phrase = approvalPhrase(block.lines);
		return phrase ? [{ block, phrase }] : [];
	});
	if (asking.length === 0) return "";
	const evidence = readEvidence();
	const bad = asking.flatMap(({ block, phrase }) => {
		const defects = blockDefects(block, phrase, evidence);
		return defects.length > 0
			? [`Q${block.number}: ${defects.join("; ")}.`]
			: [];
	});
	const cited = citedIds(
		blocks.map((b) => readDeclinedBlock(b.lines)?.text ?? "").join("\n"),
	);
	const unlisted = evidence.rows.filter(
		(r) => isOpen(r) && evidence.claimed.includes(r.ticket) && !cited.has(r.id),
	);
	if (unlisted.length > 0)
		bad.push(
			"The round asks for an approval, yet no question lists the open row(s) on the ticket this session holds: " +
				unlisted.map((r) => `${r.id} (${r.finding})`).join("; ") +
				".",
		);
	if (bad.length === 0) return "";
	return (
		"A question that asks the founder to approve a render, page or artefact " +
		"carries a `**Declined:**` block inside its own `❓ **Qn**` block, naming " +
		"the approved artefact's paths and listing every critic finding not fixed " +
		"before the approval, each with its reason, or saying `none` (R8383-1, " +
		`R8383-2, R8392-2). Its shape: ${SHAPE}. Every open row of ${DECLINES_REL} ` +
		`on those paths is cited by its id; \`node ${scriptPath("record-decline.mts")}\` ` +
		"writes a row. Defective:\n\n" +
		bad.join("\n") +
		"\n\nRe-send only the corrected question(s)."
	);
}
