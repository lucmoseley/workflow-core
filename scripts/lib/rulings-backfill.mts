import type { LedgerLine as Line } from "./delegated-decision.js";
import { isObject, isStrings } from "./json-shape.mts";
import { parseJsonl } from "./jsonl.js";
import { hasRoundMarker } from "./round-marker.js";
import { draftFaults, isDraftEntry } from "./rulings.mts";
import { DATE } from "./rulings-paths.mts";
import {
	type Draft,
	NO_RESERVE,
	type Plan,
	planWrite,
	type Texts,
} from "./rulings-write.mts";

const RULING_PHRASES: [string, RegExp][] = [
	["I've decided", /\bI(?:['’]ve| have) decided\b/i],
	["always", /\balways\b/i],
	["never", /\bnever\b/i],
	["from now on", /\bfrom now on\b/i],
	["must", /\bmust\b/i],
];

export const isDate = (v: string) => DATE.test(v);
export const isMark = (v: string) => v === "complete" || isDate(v);

export interface Comment {
	url: string;
	author: string;
	body: string;
	issueBody?: true;
}

const answerOf = (c: Comment) => ({
	url: c.url,
	author: c.author,
	body: c.body,
});

const phrasesIn = (body: string) =>
	RULING_PHRASES.filter(([, re]) => re.test(body)).map(([name]) => name);

export function issueCandidates(
	repo: string,
	issue: number,
	comments: readonly Comment[],
): object[] {
	return comments.flatMap((c, i): object[] => {
		if (hasRoundMarker(c.body)) {
			const rest = comments.slice(i + 1);
			const next = rest.findIndex((r) => hasRoundMarker(r.body));
			const answers = next < 0 ? rest : rest.slice(0, next);
			return answers.length === 0
				? []
				: [
						{
							source: "issues",
							kind: "round",
							repo,
							issue,
							roundComment: c.url,
							round: c.body,
							answers: answers.map(answerOf),
						},
					];
		}
		const phrases = phrasesIn(c.body);
		return phrases.length === 0
			? []
			: [
					{
						source: "issues",
						kind: c.issueBody ? "body" : "prose",
						repo,
						issue,
						comment: c.url,
						author: c.author,
						phrases,
						body: c.body,
					},
				];
	});
}

const inRange = (date: string, since: string, until: string | null) =>
	date >= since && (until === null || date <= until);

export interface Closed {
	number: number;
	closedAt: string;
}

export function sweepOrder<T extends Closed>(
	issues: readonly T[],
	limit: number | null,
): { issues: T[]; mark: string | null } {
	const sorted = [...issues].sort((a, b) =>
		b.closedAt.localeCompare(a.closedAt),
	);
	const edge = limit === null ? undefined : sorted[limit - 1];
	if (limit === null || sorted.length <= limit || edge === undefined)
		return { issues: sorted, mark: null };
	const last = edge.closedAt.slice(0, 10);
	const taken = sorted.filter(
		(x, i) => i < limit || x.closedAt.slice(0, 10) === last,
	);
	return { issues: taken, mark: last };
}

export type LedgerLine = Pick<
	Line,
	"comment" | "question" | "taken" | "issue" | "repo" | "at"
>;

export const ledgerInRange = (
	lines: readonly LedgerLine[],
	since: string,
	until: string | null,
) =>
	lines.filter(
		(l) => typeof l.at === "string" && inRange(l.at.slice(0, 10), since, until),
	);

export const commentIdOf = (url: string) =>
	/#issuecomment-(\d+)$/.exec(url)?.[1] ?? null;

export const ledgerCandidate = (l: LedgerLine, commentBody: string | null) => ({
	source: "ledger",
	comment: l.comment,
	question: l.question,
	taken: l.taken,
	issue: l.issue,
	repo: l.repo,
	commentBody,
});

export interface DraftRow {
	line: number;
	draft: Draft;
	newKeys: Record<string, string[]>;
}

const NOT_IN_DRAFT = ["id", "status", "supersededBy"];

const isKeyMap = (v: unknown): v is Record<string, string[]> =>
	isObject(v) &&
	Object.values(v).every((syns) => isStrings(syns) && syns.length > 0);

function shapeFaults(row: Record<string, unknown>): string[] {
	const faults = NOT_IN_DRAFT.filter((k) => k in row).map(
		(k) => `${k} is set by the write, not by the draft`,
	);
	if (row.newKeys !== undefined && !isKeyMap(row.newKeys))
		faults.push("newKeys maps each new key to a list of its synonyms");
	const keys = isStrings(row.keys) ? row.keys : [];
	for (const k of isKeyMap(row.newKeys) ? Object.keys(row.newKeys) : [])
		if (!keys.includes(k))
			faults.push(`new key ${k} is not among this draft's keys`);
	if (row.kind !== "delegated") return faults;
	if (row.newKeys !== undefined)
		faults.push(
			"a delegated draft is evidence with no keys, so it carries no newKeys",
		);
	if (!isStrings(row.governs) || row.governs.length === 0)
		faults.push(
			"a delegated draft names the paths it sets in governs; one that sets none stays in the ledger alone",
		);
	return faults;
}

function toRow(
	row: Record<string, unknown>,
	line: number,
): DraftRow | string[] {
	const { newKeys, ...draft } = row;
	if (!isDraftEntry(draft)) return draftFaults(draft);
	return {
		line,
		draft,
		newKeys: isKeyMap(newKeys) ? newKeys : {},
	};
}

export function readDrafts(text: string): {
	rows: DraftRow[];
	faults: string[];
} {
	const read = parseJsonl(text);
	const faults = read.bad.map((n) => `line ${n}: not a JSON object`);
	const rows: DraftRow[] = [];
	for (const { row, line } of read.entries) {
		const shape = shapeFaults(row);
		const got = shape.length === 0 ? toRow(row, line) : shape;
		if (Array.isArray(got))
			faults.push(...got.map((f) => `line ${line}: ${f}`));
		else rows.push(got);
	}
	return { rows, faults };
}

const withoutRegisterLine = (f: string) => f.replace(/^\S+:\d+: /, "");

const DRY_RUN_ISSUE = 1;

export function checkDrafts(texts: Texts, rows: readonly DraftRow[]): string[] {
	let at = texts;
	const faults: string[] = [];
	for (const r of rows) {
		const w = planWrite(
			at,
			{ drafts: [r.draft], newKeys: r.newKeys },
			DRY_RUN_ISSUE,
			NO_RESERVE,
		);
		if ("faults" in w)
			faults.push(
				...w.faults.map((f) => `line ${r.line}: ${withoutRegisterLine(f)}`),
			);
		else at = w.texts;
	}
	return faults;
}

export function backfillPlan(
	rows: readonly DraftRow[],
	watermark: Plan["watermark"],
): Plan {
	return {
		drafts: rows.map((r) => r.draft),
		newKeys: Object.assign({}, ...rows.map((r) => r.newKeys)),
		watermark,
	};
}
