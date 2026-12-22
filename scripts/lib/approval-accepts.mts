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

function founderText(rec: TranscriptRecord): string {
	const a = rec.attachment;
	const isQueued = isPromptQueued(a) && isFounderOrigin(a?.origin?.kind);
	if (!isQueued && !isFounderMessage(rec)) return "";
	const text = isQueued ? parseContentText(a?.prompt) : textOf(rec);
	return isMachineWrittenPrompt(text) ? "" : text;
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

// #8394
const Q_RANGE =
	/\bQ\s?\d+(?:\s*[-–—]\s*Q\s?\d+|[-–—]\d+|\s+(?:to|through)\s+Q?\s?\d+)/gi;

const isNamed = (reply: string, question: string) =>
	new RegExp(
		String.raw`\b(?:Q|question)\s?${escapeRe(question)}(?!\d)`,
		"i",
	).test(reply.replace(Q_RANGE, " "));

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
	ids: readonly string[],
	question: string,
): string[] {
	const says = `Q${question}'s **Declined:** block`;
	if (none)
		return ids.length > 0
			? [`${says} said none, so it takes --accepts ${NONE}`]
			: [];
	if (ids.length === 0)
		return [`${says} lists declined findings, so --accepts names their rows`];
	const cited = citedIds(text);
	const missing = [...cited].filter((id) => !ids.includes(id));
	const extra = ids.filter((id) => !cited.has(id));
	const isEveryItemCited = items.every((i) => citedIds(i).size > 0);
	return [
		...(missing.length > 0
			? [`${says} cites ${missing.join(", ")}, which --accepts leaves out`]
			: []),
		...(extra.length > 0 && isEveryItemCited
			? [`${says} does not cite ${extra.join(", ")}`]
			: []),
	];
}

export function acceptFaults({
	rows,
	ids,
	question,
	asked,
}: {
	rows: readonly DeclineRow[];
	ids: readonly string[];
	question: string;
	asked: readonly Asked[];
}): string[] {
	if (!question)
		return [
			...rowFaults(rows, ids),
			"--accepts takes --question <q>, the approval's Q number",
		];
	const block = asked[0] ? readDeclinedBlock(asked[0].lines) : null;
	const faults = [
		...rowFaults(rows, ids),
		...(block ? blockFaults(block, ids, question) : []),
	];
	if (asked.length === 0)
		faults.push(
			`Q${question}'s asking was not found in this session's transcript or the round --source links, so its **Declined:** block is unchecked: give --source the link of the comment that asked it`,
		);
	else if (
		ids.length > 0 &&
		!asked.some((a) => a.replies.some((r) => isNamed(r, question)))
	)
		faults.push(
			`no reply of the founder's after Q${question} names Q${question} (read: this session's transcript and the round --source links): a bulk yes does not approve a question that cites declined findings (R8384-1). Ask Q${question} again on its own, saying that his answer must name it, e.g. "Q${question} yes"; until then pay the round with \`node ${scriptPath("record-ruling.mts")} <n> --question ${question} --none "asked again on its own"\``,
		);
	return faults;
}
