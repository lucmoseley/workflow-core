import { type DeclinedBlock, readDeclinedBlock } from "./declined-block.mts";
import {
	citedIds,
	DECLINES_REL,
	type DeclineRow,
	isOpen,
} from "./declines.mts";
import { isMachineWrittenPrompt } from "./founder-typing.js";
import { commentIndex, type IssueComment } from "./issue-comments.mts";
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
	for (const rec of mainChainRecords(transcript, "main")) {
		if (rec.type === "assistant") {
			const block = blockAsking(textOf(rec), question);
			if (block) asked = { ...block, replies: [] };
		} else if (asked) {
			const text = founderText(rec);
			if (text) asked.replies.push(text);
		}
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
	const later = comments.slice(at + 1);
	const reasked = later.findIndex((c) => blockAsking(c.body, question));
	return {
		...block,
		replies: later
			.slice(0, reasked < 0 ? undefined : reasked)
			.filter((c) => !posted.has(c.id) && !hasRoundMarker(c.body))
			.map((c) => c.body),
	};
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

function rowFaults(
	rows: readonly DeclineRow[],
	ids: readonly string[],
): string[] {
	return ids.flatMap((id) => {
		const held = rows.filter((r) => r.id === id);
		if (held.length === 0) return [`${id} is not a row of ${DECLINES_REL}`];
		if (held.length > 1)
			return [`${id} names ${held.length} different rows of ${DECLINES_REL}`];
		return held
			.filter((r) => !isOpen(r))
			.map((r) => `${id} is accepted already, by ${r.acceptedBy}`);
	});
}

function blockFaults(
	{ none, items, text }: DeclinedBlock,
	{ rows, ids, question }: Accepting,
): string[] {
	const says = `Q${question}'s **Declined:** block`;
	if (none)
		return ids.length > 0
			? [`${says} said none, so it takes --accepts ${NONE}`]
			: [];
	const isAccepted = (id: string) =>
		rows.some((r) => r.id === id && !isOpen(r));
	const cited = citedIds(text);
	const missing = [...cited].filter((id) => !ids.includes(id));
	const owed = missing.filter((id) => !isAccepted(id));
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
	const faults = rowFaults(rows, ids);
	if (!question)
		return [
			...faults,
			"--accepts takes --question <q>, the approval's Q number",
		];
	if (asked.length === 0)
		return [
			...faults,
			`Q${question}'s asking was not found in this session's transcript or the round --source links, so its **Declined:** block is unchecked: give --source the link of the comment that asked it`,
		];
	const block = declinedIn(asked);
	if (!block)
		return [
			...faults,
			`the newest Q${question} carries no **Declined:** block, so it approves nothing --accepts could record: leave the flag off, or ask the approval again`,
		];
	faults.push(...blockFaults(block, accepting));
	if (
		!block.none &&
		!asked.some((a) => a.replies.some((r) => isNamed(r, question)))
	)
		faults.push(
			`no reply of the founder's after Q${question} names Q${question} (read: the round --source links, and this session's chat unless its Q${question} opens differently from that round's): a bulk yes does not approve a question that cites declined findings (R8384-1). Ask Q${question} again on its own, saying that his answer must name it, e.g. "Q${question} yes"; until then pay the round with \`node ${scriptPath("record-ruling.mts")} <n> --question ${question} --none "asked again on its own"\``,
		);
	return faults;
}
