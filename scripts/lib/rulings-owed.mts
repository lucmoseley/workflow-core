import fs from "node:fs";
import path from "node:path";
import { writeFileAtomic } from "./atomic-write.js";
import { now } from "./clock.js";
import { readText } from "./file-read.js";
import { isObject, isStrings } from "./json-shape.mts";
import { parseJsonl, readJsonl } from "./jsonl.js";
import { hasRoundMarker, splitQuestions } from "./round-marker.js";
import { digestOf, type Register } from "./rulings.mts";
import { owedFile, owedStore } from "./rulings-paths.mts";

const PAID_LEDGER = "rulings-paid.jsonl";

const CAUSES = ["round", "reversal", "github", "delegated"] as const;
type Cause = (typeof CAUSES)[number];

export interface Debt {
	cause: Cause;
	source: string;
	questions: string[];
	asks?: Record<string, string>;
	at: string;
}

const isDebt = (v: unknown): v is Debt =>
	isObject(v) &&
	CAUSES.includes(v.cause as Cause) &&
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

export type Want =
	| { question: string }
	| { cause: "reversal" }
	| { cause: "delegated"; issue: number };

const wants = (want: Want) => (d: Debt) => {
	if ("question" in want)
		return (
			(d.cause === "round" || d.cause === "github") &&
			d.questions.includes(want.question)
		);
	if (want.cause === "delegated")
		return d.cause === "delegated" && d.source === delegatedSource(want.issue);
	return d.cause === "reversal";
};

export const delegatedSource = (issue: number) => `you decide, #${issue}`;

export const findDebt = (debts: readonly Debt[], want: Want) =>
	debts.find(wants(want));

function unpaidWhy(want: Want): string {
	if ("question" in want) return `no owed round asks Q${want.question}`;
	if (want.cause === "reversal")
		return "no reversal in the founder's prose is owed";
	return `no "you decide" answer on #${want.issue} is owed`;
}

type Payment = { paid: Debt } | { why: string };

export function payDebt(sessionId: string, want: Want, root?: string): Payment {
	const debts = readOwed(sessionId, root);
	const debt = findDebt(debts, want);
	if (debt === undefined)
		return {
			why: `${unpaidWhy(want)}; owed: ${describeDebts(debts)}`,
		};
	const left =
		"question" in want ? debt.questions.filter((q) => q !== want.question) : [];
	const rest = debts.filter((d) => d !== debt);
	writeOwed(
		sessionId,
		left.length > 0 ? [...rest, { ...debt, questions: left }] : rest,
		root,
	);
	return { paid: debt };
}

const CAUSE_TEXT: Record<Cause, string> = {
	round: "an answered round",
	reversal: "a reversal in the founder's prose",
	github: "a round answered on GitHub",
	delegated: "a choice the founder handed to you",
};

export const describeDebt = (d: Debt) =>
	`${CAUSE_TEXT[d.cause]} (${d.source})${d.questions.length > 0 ? `, questions still unrecorded: ${d.questions.map((q) => `Q${q}`).join(", ")}` : ""}`;

const describeDebts = (debts: readonly Debt[]) =>
	debts.length === 0 ? "none" : debts.map(describeDebt).join("; ");

const paidFile = (root?: string) => path.join(owedStore(root), PAID_LEDGER);

export function recordPaid(
	row: { source: string; why: string; session: string | null },
	root?: string,
) {
	fs.appendFileSync(
		paidFile(root),
		`${JSON.stringify({ ...row, at: new Date(now()).toISOString() })}\n`,
	);
}

export const askSource = (ask: string) => `ask ${ask}`;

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

export function lastReply(transcript: string): string {
	const { rows } = parseJsonl(transcript);
	const parts: string[] = [];
	let seen = false;
	for (const rec of rows.reverse()) {
		if (rec.isSidechain) continue;
		if (rec.type === "assistant") {
			seen = true;
			parts.unshift(...textOf(rec));
		} else if (rec.type === "user" && seen) break;
	}
	return parts.join("\n");
}

type Block = ReturnType<typeof splitQuestions>[number];

const askOf = (b: Block) =>
	digestOf(
		(b.lines[0] ?? "")
			.replace(/[\u2010-\u2015-]/g, "-")
			.replace(/\s+/g, "")
			.toLowerCase(),
	);

const asksOf = (blocks: readonly Block[]) =>
	Object.fromEntries(blocks.map((b) => [b.number, askOf(b)]));

export function roundDebt(reply: string): Omit<Debt, "at"> | null {
	const blocks = splitQuestions(reply);
	if (blocks.length === 0) return null;
	return {
		cause: "round",
		source: `round ${digestOf(reply)}: ${blocks.map((b) => `Q${b.number}`).join(", ")}`,
		questions: blocks.map((b) => b.number),
		asks: asksOf(blocks),
	};
}

export const reversalDebt = (prompt: string): Omit<Debt, "at"> => ({
	cause: "reversal",
	source: `prose ${digestOf(prompt)}`,
	questions: [],
});

interface IssueComment {
	body: string;
	html_url: string;
	created_at: string;
}

export function githubDebt(
	n: number,
	comments: readonly IssueComment[],
	reg: Register,
	paid: ReadonlyMap<string, string>,
): Omit<Debt, "at"> | null {
	const at = comments.findLastIndex((c) => hasRoundMarker(c.body));
	const round = comments[at];
	if (!round || at === comments.length - 1) return null;
	const day = round.created_at.slice(0, 10);
	const cites = new RegExp(`#${n}\\b`);
	const recorded = reg.entries.some(
		(e) =>
			e.source.includes(round.html_url) ||
			(cites.test(e.source) && e.date >= day),
	);
	const blocks = splitQuestions(round.body);
	const posted = Date.parse(round.created_at);
	const paidSince = (source: string) =>
		Date.parse(paid.get(source) ?? "") >= posted;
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
