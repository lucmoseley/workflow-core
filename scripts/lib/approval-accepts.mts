import { type DeclinedBlock, readDeclinedBlock } from "./declined-block.mts";
import {
	citedIds,
	closingFaults,
	type DeclineRow,
	isOpen,
} from "./declines.mts";
import { isMachineWrittenPrompt } from "./founder-typing.js";
import { commentIndex, type IssueComment } from "./issue-comments.mts";
import { hasRoundMarker, splitQuestions } from "./round-marker.js";
import { askOf, isFounderComment } from "./rulings-owed.mts";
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
	hasReplied: boolean;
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

const HARNESS_RECORD =
	/^\s*(?:<(?:local-)?command-|\[Request interrupted by user)/;
const SHELL_ECHO = /<(bash-(?:input|stdout|stderr))>[\s\S]*?<\/\1>/g;

function founderText(rec: TranscriptRecord): string {
	const a = rec.attachment;
	const isQueued = isPromptQueued(a) && isFounderOrigin(a?.origin?.kind);
	if (!isQueued && !isFounderMessage(rec)) return "";
	const text = isQueued ? parseContentText(a?.prompt) : textOf(rec);
	return isMachineWrittenPrompt(text) || HARNESS_RECORD.test(text)
		? ""
		: text.replace(SHELL_ECHO, " ").trim();
}

const flat = (text: string) => text.replace(/\s+/g, " ").trim();

export function isSaidInTranscript(transcript: string, words: string): boolean {
	const said = flat(words);
	if (!said) return false;
	for (const rec of mainChainRecords(transcript, "main"))
		if (flat(founderText(rec)).includes(said)) return true;
	return false;
}

export function askedInTranscript(
	transcript: string,
	question: string,
): Asked | null {
	let asked: Asked | null = null;
	for (const rec of mainChainRecords(transcript, "main")) {
		if (rec.type === "assistant") {
			const said = textOf(rec);
			const block = blockAsking(said, question);
			if (block) asked = { ...block, hasReplied: false };
			continue;
		}
		if (asked && founderText(rec)) asked.hasReplied = true;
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
	const round = comments[at];
	const block = blockAsking(round?.body ?? "", question);
	if (!round || !block) return null;
	const asked: Asked = { ...block, hasReplied: false };
	for (const c of comments.slice(at + 1)) {
		if (blockAsking(c.body, question)) break;
		if (isFounderComment(c, round, posted) && !hasRoundMarker(c.body))
			asked.hasReplied = true;
	}
	return asked;
}

export function pickAsked(issue: Asked | null, chat: Asked | null): Asked[] {
	const isChatTheSame = !issue || (chat && askOf(chat) === askOf(issue));
	return [issue, isChatTheSame ? chat : null].filter((a) => a !== null);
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
	if (!asked.some((a) => a.hasReplied))
		faults.push(
			`the founder has not replied since Q${question} was shown (read: the round --source links, and this session's chat unless its Q${question} opens differently from that round's), so nothing approves it yet`, // ruling:R8420-1
		);
	return faults;
}
