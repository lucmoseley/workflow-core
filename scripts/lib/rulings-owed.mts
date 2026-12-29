import fs from "node:fs";
import path from "node:path";
import { writeFileAtomic } from "./atomic-write.js";
import { now } from "./clock.js";
import { readText } from "./file-read.js";
import { worktreeRoot } from "./host-root.js";
import { commentIndex, type IssueComment } from "./issue-comments.mts";
import { isObject, isStrings } from "./json-shape.mts";
import { parseJsonl, readJsonl } from "./jsonl.js";
import { requiredGroup } from "./regex-group.mts";
import { hasRoundMarker, splitQuestions } from "./round-marker.js";
import { digestOf, type Register } from "./rulings.mts";
import { ID, owedFile, PAID_REL } from "./rulings-paths.mts";

const CAUSES = ["round", "github", "delegated", "filing"] as const;
type Cause = (typeof CAUSES)[number];

export interface Debt {
	// workflow-core#8140
	cause: Cause | (string & {});
	source: string;
	questions: string[];
	asks?: Record<string, string>;
	at: string;
}

const isDebt = (v: unknown): v is Debt =>
	isObject(v) &&
	typeof v.cause === "string" &&
	typeof v.source === "string" &&
	isStrings(v.questions) &&
	(v.asks === undefined ||
		(isObject(v.asks) &&
			Object.values(v.asks).every((a) => typeof a === "string"))) &&
	typeof v.at === "string";

export function readOwed(sessionId: string, root?: string): Debt[] {
	const read = readText(owedFile(sessionId, root));
	if (read.state !== "read") return [];
	let value: unknown;
	try {
		value = JSON.parse(read.data);
	} catch {
		return [];
	}
	return Array.isArray(value) ? value.filter(isDebt) : [];
}

function writeOwed(sessionId: string, debts: Debt[], root?: string) {
	const file = owedFile(sessionId, root);
	if (debts.length === 0) fs.rmSync(file, { force: true });
	else writeFileAtomic(file, `${JSON.stringify(debts)}\n`);
}

export function addDebt(
	sessionId: string,
	debt: Omit<Debt, "at">,
	root?: string,
): boolean {
	const debts = readOwed(sessionId, root);
	if (debts.some((d) => d.source === debt.source)) return false;
	writeOwed(
		sessionId,
		[...debts, { ...debt, at: new Date(now()).toISOString() }],
		root,
	);
	return true;
}

const isAnswerCause = (cause: Debt["cause"] | undefined) =>
	cause === "round" || cause === "github";

const asksQuestions = (d: Debt) => isAnswerCause(d.cause);

const questionList = (qs: readonly string[]) =>
	qs.map((q) => `Q${q}`).join(", ");

export type Want =
	| { question: string }
	| { cause: "delegated"; issue: number }
	| { cause: "filing"; repo: string; issue: number };

const wants = (want: Want) => (d: Debt) => {
	if ("question" in want)
		return asksQuestions(d) && d.questions.includes(want.question);
	if (want.cause === "delegated")
		return d.cause === "delegated" && d.source === delegatedSource(want.issue);
	return (
		d.cause === "filing" && d.source === filingSource(want.repo, want.issue)
	);
};

export const delegatedSource = (issue: number) => `you decide, #${issue}`;

const filingSource = (repo: string, issue: number) => `filed ${repo}#${issue}`;

export const filingDebt = (repo: string, issue: number): Omit<Debt, "at"> => ({
	cause: "filing",
	source: filingSource(repo, issue),
	questions: [],
});

export const findDebt = (debts: readonly Debt[], want: Want) =>
	debts.find(wants(want));

function unpaidWhy(want: Want): string {
	if ("question" in want) return `no owed round asks Q${want.question}`;
	if (want.cause === "filing")
		return `no ticket ${want.repo}#${want.issue} filed from the founder's words is owed`;
	return `no "you decide" answer on #${want.issue} is owed`;
}

type Payment = { paid: Debt } | { why: string };

export function owedDebt(
	sessionId: string,
	want: Want,
	root?: string,
): { debt: Debt } | { why: string } {
	const debts = readOwed(sessionId, root);
	const debt = findDebt(debts, want);
	return debt === undefined
		? { why: `${unpaidWhy(want)}; owed: ${describeDebts(debts)}` }
		: { debt };
}

export const questionsLeft = (debt: Debt, want: Want) =>
	"question" in want ? debt.questions.filter((q) => q !== want.question) : [];

export function payDebt(sessionId: string, want: Want, root?: string): Payment {
	const owed = owedDebt(sessionId, want, root);
	if ("why" in owed) return owed;
	const { debt } = owed;
	const left = questionsLeft(debt, want);
	const rest = readOwed(sessionId, root).filter(
		(d) => d.source !== debt.source,
	);
	writeOwed(
		sessionId,
		left.length > 0 ? [...rest, { ...debt, questions: left }] : rest,
		root,
	);
	return { paid: debt };
}

const CAUSE_TEXT: Record<Cause, string> = {
	round: "an answered round",
	github: "a round answered on GitHub",
	delegated: "a choice the founder handed to you",
	filing: "a ticket filed from the founder's words",
};

export const describeDebt = (d: Debt) =>
	`${CAUSE_TEXT[d.cause as Cause] ?? d.cause} (${d.source})${d.questions.length > 0 ? `, questions still unrecorded: ${d.questions.map((q) => `Q${q}`).join(", ")}` : ""}`;

const describeDebts = (debts: readonly Debt[]) =>
	debts.length === 0 ? "none" : debts.map(describeDebt).join("; ");

const paidFile = (root?: string) => path.join(root ?? worktreeRoot(), PAID_REL);

export interface PaidRow {
	source: string;
	why: string;
	session: string | null;
	at: string;
	issue?: number;
	check?: Cause | (string & {});
}

const isPaidRow = (v: unknown): v is PaidRow =>
	isObject(v) &&
	typeof v.source === "string" &&
	typeof v.why === "string" &&
	(typeof v.session === "string" || v.session === null) &&
	typeof v.at === "string" &&
	(v.issue === undefined || Number.isInteger(v.issue)) &&
	(v.check === undefined || typeof v.check === "string");

export const parsePaidRows = (text: string): PaidRow[] =>
	parseJsonl(text).rows.filter((r): r is Record<string, unknown> & PaidRow =>
		isPaidRow(r),
	);

type NewPayment = Omit<PaidRow, "at"> & { issue: number };

const isPaidUnder = (debt: Debt, session: string | null) => (r: PaidRow) =>
	r.session === session && r.at >= debt.at;

function isPaid(row: NewPayment, debt: Debt, root?: string): boolean {
	const isSincePaid = isPaidUnder(debt, row.session);
	const namesIds = parsePaidIds(row.why).length > 0;
	return readPaidRows(root).some(
		(r) =>
			r.source === row.source &&
			(namesIds
				? r.why === row.why
				: isSincePaid(r) && parsePaidIds(r.why).length === 0),
	);
}

export function recordPaid(row: NewPayment, debt: Debt, root?: string) {
	if (isPaid(row, debt, root)) return; // ruling:R8582-1
	fs.mkdirSync(path.dirname(paidFile(root)), { recursive: true });
	fs.appendFileSync(
		paidFile(root),
		`${JSON.stringify({ ...row, at: new Date(now()).toISOString() })}\n`,
	);
}

export const askSource = (ask: string) => `ask ${ask}`;

const ID_SEPARATOR = ", ";

export const joinPaidIds = (ids: readonly string[]) => ids.join(ID_SEPARATOR);

function parsePaidIds(why: string): string[] {
	const ids = why.split(ID_SEPARATOR);
	return ids.every((id) => ID.test(id)) ? ids : [];
}

const isAnswerPayment = (r: PaidRow) =>
	r.source.startsWith(askSource("")) || isAnswerCause(r.check);

function readPaidRows(root?: string): PaidRow[] {
	const read = readText(paidFile(root));
	if (read.state === "unreadable")
		throw new Error(`${PAID_REL} could not be read: ${read.message}`);
	return parsePaidRows(read.state === "read" ? read.data : "");
}

const paySources = (debt: Debt, want: Want): string[] => {
	const ask = "question" in want ? debt.asks?.[want.question] : undefined;
	return ask ? [askSource(ask)] : [debt.source];
};

export function readIdsPaidUnder(
	session: string,
	debt: Debt,
	want: Want,
	root?: string,
): string[] {
	const sources = paySources(debt, want);
	return readPaidRows(root)
		.filter(isPaidUnder(debt, session))
		.filter((r) => sources.includes(r.source))
		.flatMap((r) => parsePaidIds(r.why));
}

export const readPaidIds = (root?: string): Set<string> =>
	new Set(readPaidRows(root).flatMap((r) => parsePaidIds(r.why)));

export const readAnsweredIds = (root?: string): Set<string> =>
	new Set(
		readPaidRows(root)
			.filter(isAnswerPayment)
			.flatMap((r) => parsePaidIds(r.why)),
	);

export function readRecordedAt(root?: string): Map<string, string> {
	const out = new Map<string, string>();
	for (const { why, at } of readPaidRows(root))
		for (const id of parsePaidIds(why)) {
			const first = out.get(id);
			if (!first || at < first) out.set(id, at);
		}
	return out;
}

export function paidAt(root?: string): Map<string, string> {
	const read = readJsonl(paidFile(root));
	return new Map(
		(read?.rows ?? []).flatMap((r: Record<string, unknown>) =>
			typeof r.source === "string" && typeof r.at === "string"
				? [[r.source, r.at] as const]
				: [],
		),
	);
}

const textOf = (rec: Record<string, unknown>): string[] => {
	const content = isObject(rec.message) ? rec.message.content : undefined;
	if (!Array.isArray(content)) return [];
	return content.flatMap((p) =>
		isObject(p) && p.type === "text" && typeof p.text === "string"
			? [p.text]
			: [],
	);
};

function* mainRowsNewestFirst(transcript: string) {
	const { rows } = parseJsonl(transcript);
	for (const rec of rows.reverse()) if (!rec.isSidechain) yield rec;
}

export function lastReply(transcript: string): string {
	const parts: string[] = [];
	let seen = false;
	for (const rec of mainRowsNewestFirst(transcript)) {
		if (rec.type === "assistant") {
			seen = true;
			parts.unshift(...textOf(rec));
		} else if (rec.type === "user" && seen) break;
	}
	return parts.join("\n");
}

type Block = ReturnType<typeof splitQuestions>[number];

// guess, workflow-core#7854: WSL2's clock drift against GitHub's
const CLOCK_SKEW_MS = 5 * 60_000;

const DASHES = /[\u2010-\u2015-]/g;

export const askOf = (b: Block) =>
	digestOf(
		(b.lines[0] ?? "").replace(DASHES, "-").replace(/\s+/g, "").toLowerCase(),
	);

const asksOf = (blocks: readonly Block[]) =>
	Object.fromEntries(blocks.map((b) => [b.number, askOf(b)]));

export function roundDebt(reply: string): Omit<Debt, "at"> | null {
	const blocks = splitQuestions(reply);
	const questions = blocks.map((b) => b.number);
	if (questions.length === 0) return null;
	return {
		cause: "round",
		source: `round ${digestOf(reply)}: ${questionList(questions)}`,
		questions,
		asks: asksOf(blocks),
	};
}

// workflow-core#7852
const Q_REF = "[*`]*Q\\d+[*`]*";
const POINTER = new RegExp(
	`needs input:\\s*(${Q_REF}(?:\\s*(?:[-–—,&/]|and|to)\\s*${Q_REF})*)\\s+above\\b`,
	"gu",
);
const Q_NUMBER = /Q(\d+)/gu;
const RANGE = /[-–—]|\bto\b/u;

function pointedQuestions(reply: string): string[] {
	const out = new Set<string>();
	for (const m of reply.matchAll(POINTER)) {
		const list = requiredGroup(m, 1, POINTER);
		let last: { n: number; end: number } | null = null;
		for (const q of list.matchAll(Q_NUMBER)) {
			const n = Number(requiredGroup(q, 1, Q_NUMBER));
			if (last && RANGE.test(list.slice(last.end, q.index)))
				for (let k = last.n + 1; k < n; k++) out.add(String(k));
			out.add(String(n));
			last = { n, end: q.index + q[0].length };
		}
	}
	return [...out];
}

function printedAsks(
	transcript: string,
	questions: readonly string[],
): Record<string, string> {
	for (const rec of mainRowsNewestFirst(transcript)) {
		if (rec.type !== "assistant") continue;
		for (const text of textOf(rec).reverse()) {
			const blocks = splitQuestions(text).filter((b) =>
				questions.includes(b.number),
			);
			if (blocks.length === questions.length) return asksOf(blocks);
		}
	}
	return {};
}

export function pointerDebt(
	reply: string,
	owed: readonly Debt[],
	transcript: string,
): Omit<Debt, "at"> | null {
	if (hasRoundMarker(reply)) return null;
	const asked = new Set(owed.filter(asksQuestions).flatMap((d) => d.questions));
	const questions = pointedQuestions(reply).filter((q) => !asked.has(q));
	if (questions.length === 0) return null;
	return {
		cause: "round",
		source: `round pointed at ${digestOf(reply)}: ${questionList(questions)}`,
		questions,
		asks: printedAsks(transcript, questions),
	};
}

export const isFounderComment = (
	c: IssueComment,
	round: IssueComment,
	posted: ReadonlySet<number>,
): boolean => c.login === round.login && !posted.has(c.id);

export function replyAfter(
	comments: readonly IssueComment[],
	at: number,
	posted: ReadonlySet<number>,
): IssueComment | undefined {
	const round = comments[at];
	return (
		round &&
		comments
			.slice(at + 1)
			.find((c) => hasRoundMarker(c.body) || isFounderComment(c, round, posted))
	);
}

export function answeredRoundFault(
	commentId: string,
	comments: readonly IssueComment[],
	question: string,
	posted: ReadonlySet<number>,
): string | null {
	const link = `comment ${commentId}`;
	const at = commentIndex(comments, commentId);
	const round = comments[at];
	if (!round) return `${link} is not a comment on its issue`;
	if (!hasRoundMarker(round.body)) return `${link} carries no round marker`;
	const reply = replyAfter(comments, at, posted);
	if (!reply) return `no reply follows ${link}`;
	if (hasRoundMarker(reply.body))
		return `the first comment after ${link} that no session posted is another round, not a reply`;
	if (
		question &&
		!splitQuestions(round.body).some((b) => b.number === question)
	)
		return `${link} asks no Q${question}`;
	return null;
}

export function githubDebt(
	n: number,
	comments: readonly IssueComment[],
	reg: Register,
	{
		paid,
		posted,
	}: { paid: ReadonlyMap<string, string>; posted: ReadonlySet<number> },
): Omit<Debt, "at"> | null {
	const at = comments.findLastIndex((c) => hasRoundMarker(c.body));
	const round = comments[at];
	if (!round) return null;
	const after = comments.slice(at + 1);
	if (!after.some((c) => isFounderComment(c, round, posted))) return null;
	const day = round.created_at.slice(0, 10);
	const cites = new RegExp(`#${n}\\b`);
	const recorded = reg.entries.some(
		(e) =>
			e.source.includes(round.html_url) ||
			(cites.test(e.source) && e.date >= day),
	);
	const blocks = splitQuestions(round.body);
	const countsFrom = Date.parse(round.created_at) - CLOCK_SKEW_MS;
	const paidSince = (source: string) =>
		Date.parse(paid.get(source) ?? "") >= countsFrom;
	const settledByPayment =
		paid.has(round.html_url) ||
		(blocks.length > 0 && blocks.every((b) => paidSince(askSource(askOf(b)))));
	if (recorded || settledByPayment) return null;
	return {
		cause: "github",
		source: round.html_url,
		questions: blocks.map((b) => b.number),
		asks: asksOf(blocks),
	};
}
