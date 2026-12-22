import { type DeclinedBlock, readDeclinedBlock } from "./declined-block.mts";
import {
	citedIds,
	closingFaults,
	type DeclineRow,
	isOpen,
} from "./declines.mts";
import { isMachineWrittenPrompt } from "./founder-typing.js";
import { commentIndex, type IssueComment } from "./issue-comments.mts";
import { shownQuestions } from "./lone-yes.mts";
import { escapeRe } from "./regex-group.mts";
import { hasRoundMarker, splitQuestions } from "./round-marker.js";
import { askOf } from "./rulings-owed.mts";
import { scriptPath } from "./script-path.js";
import { isFounderMessage, textOf } from "./tool-calls-since.js";
import {
	isFounderOrigin,
	isPromptQueued,
	mainChainRecords,
	parseContentText,
	type TranscriptRecord,
} from "./transcript.js";

const NONE = "none";
const DECLINE_ID = /^D[1-9]\d*-[1-9]\d*$/;

export interface Asked {
	number: string;
	lines: string[];
	replies: string[];
	hasLoneYes: boolean;
}

export function parseAccepts(raw: string, faults: string[]): string[] {
	if (raw.trim() === NONE) return [];
	const ids = [...new Set(raw.split(",").map((s) => s.trim()))].filter(Boolean);
	const bad = ids.filter((id) => !DECLINE_ID.test(id));
	if (ids.length === 0 || bad.length > 0)
		faults.push(
			`--accepts takes D<ticket>-<n>[,…] or ${NONE}${bad.length > 0 ? `, not ${bad.join(", ")}` : ""}`,
		);
	return ids;
}

const blockAsking = (text: string, question: string) =>
	splitQuestions(text).findLast((b) => b.number === question);

const SHELL_ECHO = /<(bash-(?:input|stdout|stderr))>[\s\S]*?<\/\1>/g;

function founderText(rec: TranscriptRecord): string {
	const a = rec.attachment;
	const isQueued = isPromptQueued(a) && isFounderOrigin(a?.origin?.kind);
	if (!isQueued && !isFounderMessage(rec)) return "";
	const text = isQueued ? parseContentText(a?.prompt) : textOf(rec);
	return isMachineWrittenPrompt(text)
		? ""
		: text.replace(SHELL_ECHO, " ").trim();
}

export function askedInTranscript(
	transcript: string,
	question: string,
): Asked | null {
	let asked: Asked | null = null;
	const shown = shownQuestions();
	for (const rec of mainChainRecords(transcript, "main")) {
		if (rec.type === "assistant") {
			const said = textOf(rec);
			shown.show(said);
			const block = blockAsking(said, question);
			if (block) asked = { ...block, replies: [], hasLoneYes: false };
			continue;
		}
		const text = founderText(rec);
		if (!text) continue;
		const approved = shown.answer(text);
		asked?.replies.push(text);
		if (asked && approved === question) asked.hasLoneYes = true;
	}
	return asked;
}

export function askedInComments(
	comments: readonly IssueComment[],
	commentId: string,
	question: string,
	posted: ReadonlySet<number>,
): Asked | null {
	const at = commentIndex(comments, commentId);
	const block = blockAsking(comments[at]?.body ?? "", question);
	if (!block) return null;
	const asked: Asked = { ...block, replies: [], hasLoneYes: false };
	const shown = shownQuestions();
	for (const [i, c] of comments.entries()) {
		if (i > at && blockAsking(c.body, question)) break;
		if (posted.has(c.id) || hasRoundMarker(c.body)) {
			shown.show(c.body);
			continue;
		}
		const approved = shown.answer(c.body);
		if (i < at) continue;
		asked.replies.push(c.body);
		if (approved === question) asked.hasLoneYes = true;
	}
	return asked;
}

export function pickAsked(issue: Asked | null, chat: Asked | null): Asked[] {
	const isChatTheSame = !issue || (chat && askOf(chat) === askOf(issue));
	return [issue, isChatTheSame ? chat : null].filter((a) => a !== null);
}

const Q_RANGE =
	/\bQ\s?\d+(?:\s*[-–—]\s*Q\s?\d+|[-–—]\d+|\s+(?:to|through)\s+Q?\s?\d+)/gi;

const Q_LIST =
	/\bQ\s?\d+(?:\s*(?:[,&+/]\s*(?:and\s+)?|and\s+)\d+(?=\s*(?:$|[,;:.!&+/]|and\b|yes\b|ok\b|approved?\b|accept)))+/gi;

const spellQs = (list: string) =>
	list.replace(/(?<![\dQ])(?<!Q\s)\d+/gi, "Q$&");

const isNamed = (reply: string, question: string) =>
	new RegExp(
		String.raw`\b(?:Q|question)\s?${escapeRe(question)}(?!\d)`,
		"i",
	).test(reply.replace(Q_RANGE, " ").replace(Q_LIST, spellQs));

const isApprovedBy = ({ replies, hasLoneYes }: Asked, question: string) =>
	hasLoneYes || replies.some((r) => isNamed(r, question));

function blockFaults(
	{ none, items, text }: DeclinedBlock,
	{ rows, ids, question }: Accepting,
): string[] {
	const says = `Q${question}'s **Declined:** block`;
	if (none)
		return ids.length > 0
			? [`${says} said none, so it takes --accepts ${NONE}`]
			: [];
	const isClosed = (id: string) => rows.some((r) => r.id === id && !isOpen(r));
	const cited = citedIds(text);
	const missing = [...cited].filter((id) => !ids.includes(id));
	const owed = missing.filter((id) => !isClosed(id));
	const extra = ids.filter((id) => !cited.has(id));
	const isEveryItemCited = items.every((i) => citedIds(i).size > 0);
	if (ids.length === 0 && !isEveryItemCited)
		return [`${says} lists declined findings, so --accepts names their rows`];
	return [
		...(owed.length > 0
			? [`${says} cites ${owed.join(", ")}, which --accepts leaves out`]
			: []),
		...(extra.length > 0 && isEveryItemCited
			? [`${says} does not cite ${extra.join(", ")}`]
			: []),
	];
}

interface Accepting {
	rows: readonly DeclineRow[];
	ids: readonly string[];
	question: string;
}

const declinedIn = (asked: readonly Asked[]) =>
	asked[0] ? readDeclinedBlock(asked[0].lines) : null;

export const unflaggedFaults = (
	question: string,
	asked: readonly Asked[],
): string[] =>
	declinedIn(asked)
		? [
				`Q${question} carries a **Declined:** block, so its approval takes --accepts D<ticket>-<n>[,…]|${NONE}`,
			]
		: [];

export function acceptFaults({
	asked,
	...accepting
}: Accepting & { asked: readonly Asked[] }): string[] {
	const { rows, ids, question } = accepting;
	const faults = closingFaults(rows, ids);
	if (!question)
		return [
			...faults,
			"--accepts takes --question <q>, the approval's Q number",
		];
	if (asked.length === 0)
		return [
			...faults,
			`Q${question}'s asking was not found in this session's transcript or the round --source links: give --source the link of the comment that asked it`,
		];
	const block = declinedIn(asked);
	if (!block)
		return [
			...faults,
			`the newest Q${question} carries no **Declined:** block: leave the flag off, or ask the approval again`,
		];
	faults.push(...blockFaults(block, accepting));
	if (!block.none && !asked.some((a) => isApprovedBy(a, question)))
		faults.push(
			`no reply of the founder's after Q${question} names Q${question}, or is a plain yes given while Q${question} was the only question shown since his last reply (read: the round --source links, and this session's chat unless its Q${question} opens differently from that round's). Under R8384-1 and R8418-1, ask Q${question} again on its own; until then pay the round with \`node ${scriptPath("record-ruling.mts")} <n> --question ${question} --none "asked again on its own"\``,
		);
	return faults;
}
