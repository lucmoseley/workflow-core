const { OPTION_LABEL, splitQuestions } = require("./round-marker");
const { citedIds, openRowsUnder, DECLINES_REL } = require("./declines.js");

// #8393 Values: set from the approval rounds #8382 §2 counted
const ARTEFACT = String.raw`\b(?:render(?:s|ed|ing)?|page|screenshot|picture|preview|artefact|artifact|mock-?up|design|site)s?\b`;
const SHIP_VERB = String.raw`\b(?:accept|publish|ship|release)(?:s|es|ed|ing)?\b`;
const APPROVAL_WORDING = [
	/\bgo(?:es|ing)?\s+live\b/i,
	/\bapprov(?:e|es|ed|ing|al)\b/i,
	/\bsign(?:s|ed|ing)?[\s-]?off\b/i,
	new RegExp(`${SHIP_VERB}[^\\n]*${ARTEFACT}`, "i"),
	new RegExp(`${ARTEFACT}[^\\n]*${SHIP_VERB}`, "i"),
	/\bas (?:rendered|pictured)\b/i,
	/\blooks? right\b/i,
];

const DECLINED_LINE = /^\s{0,3}(?:[-*+]\s+)?\*\*Declined:?\*\*:?\s*(.*)$/;
const LIST_ITEM = /^\s{0,3}[-*+]\s+(\S.*)$/;
const CODE_SPAN = /`([^`\n]+)`/g;
const URL = /https?:\/\/\S+/g;
const NONE = /^[\s\W]*none[\s\W]*$/i;
const HAS_REASON = /\S\s*(?:—|–|:|\s-\s|\bbecause\b)\s*\S/;

const SHAPE =
	"`**Declined:** `<artefact path>` — none`, or `**Declined:** `<artefact path>`` " +
	"followed by one line per finding, `- D<ticket>-<n> <finding>: <reason>`";

/**
 * @param {string[]} lines
 * @returns {string | undefined}
 */
function approvalPhrase(lines) {
	const asked = lines
		.filter((l, i) => i === 0 || OPTION_LABEL.test(l))
		.map((l) => l.replace(CODE_SPAN, " ").replace(URL, " "));
	return asked
		.flatMap((text) => APPROVAL_WORDING.map((re) => text.match(re)?.[0]))
		.find((phrase) => phrase !== undefined);
}

/**
 * @typedef {{ paths: string[], none: boolean, items: string[] }} DeclinedBlock
 */

/**
 * @param {string[]} lines
 * @returns {DeclinedBlock | null}
 */
function readDeclinedBlock(lines) {
	const at = lines.findIndex((l) => DECLINED_LINE.test(l));
	if (at < 0) return null;
	const head = lines[at]?.match(DECLINED_LINE)?.[1] ?? "";
	const paths = [...head.matchAll(CODE_SPAN)].map((m) => m[1] ?? "");
	const rest = head.replace(CODE_SPAN, " ").replace(/^[\s,;—–-]+/, "");
	const none = NONE.test(rest) && /none/i.test(rest);
	/** @type {string[]} */
	const items = [];
	if (!none && rest.replace(/[\s\W]/g, "")) items.push(rest.trim());
	for (const line of lines.slice(at + 1)) {
		const m = line.match(LIST_ITEM);
		if (!m) break;
		items.push(m[1] ?? "");
	}
	return { paths, none, items };
}

/**
 * @typedef {{ rows: import("./declines.js").DeclineRow[], claimed: number[] }} DeclineEvidence
 */

/**
 * @param {{ number: string, lines: string[] }} block
 * @param {string} phrase
 * @param {DeclineEvidence} evidence
 * @returns {string[]}
 */
function blockDefects(block, phrase, evidence) {
	const declined = readDeclinedBlock(block.lines);
	if (!declined)
		return [
			`asks for an approval (“${phrase}”) and carries no \`**Declined:**\` block`,
		];
	/** @type {string[]} */
	const defects = [];
	if (!declined.none && declined.items.length === 0)
		defects.push(
			"its `**Declined:**` block neither says `none` nor lists a finding",
		);
	const reasonless = declined.items.filter((i) => !HAS_REASON.test(i));
	if (reasonless.length > 0)
		defects.push(
			`its \`**Declined:**\` line(s) ${reasonless.map((i) => `“${i.slice(0, 60)}”`).join(", ")} give no reason`,
		);
	const cited = citedIds(block.lines.join("\n"));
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

/**
 * @param {string} message
 * @param {() => DeclineEvidence} readEvidence
 * @returns {string}
 */
function declinedBlockReason(message, readEvidence) {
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
	const cited = citedIds(blocks.flatMap((b) => b.lines).join("\n"));
	const unlisted = evidence.rows.filter(
		(r) =>
			!String(r.acceptedBy ?? "").trim() &&
			evidence.claimed.includes(r.ticket) &&
			!cited.has(r.id),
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
		"on those paths is cited by its id; `node scripts/record-decline.js` " +
		"writes a row. Defective:\n\n" +
		bad.join("\n") +
		"\n\nRe-send only the corrected question(s)."
	);
}

module.exports = { approvalPhrase, declinedBlockReason, readDeclinedBlock };
