import type { LedgerLine as Line } from "./delegated-decision.js";
import { isObject, isStrings } from "./json-shape.mts";
import { parseJsonl } from "./jsonl.js";
import { hasRoundMarker } from "./round-marker.js";
import { digestOf, draftFaults, isDraftEntry } from "./rulings.mts";
import { DATE } from "./rulings-paths.mts";
import {
	type Draft,
	NO_RESERVE,
	type Plan,
	planWrite,
	type Texts,
} from "./rulings-write.mts";

// guess, #7728
const SPOT_CHECK_ONE_IN = 10;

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
	unsureClass: boolean;
	newKeys: Record<string, string[]>;
}

const NOT_IN_DRAFT = ["id", "status", "supersededBy", "replaces"];

const isKeyMap = (v: unknown): v is Record<string, string[]> =>
	isObject(v) &&
	Object.values(v).every((syns) => isStrings(syns) && syns.length > 0);

function shapeFaults(row: Record<string, unknown>): string[] {
	const faults = NOT_IN_DRAFT.filter((k) => k in row).map(
		(k) => `${k} is set by the write, not by the draft`,
	);
	if (row.unsureClass !== undefined && typeof row.unsureClass !== "boolean")
		faults.push("unsureClass must be true or false");
	if (row.newKeys !== undefined && !isKeyMap(row.newKeys))
		faults.push("newKeys maps each new key to a list of its synonyms");
	const keys = isStrings(row.keys) ? row.keys : [];
	for (const k of isKeyMap(row.newKeys) ? Object.keys(row.newKeys) : [])
		if (!keys.includes(k))
			faults.push(`new key ${k} is not among this draft's keys`);
	if (row.kind !== "delegated") return faults;
	if (row.unsureClass !== undefined || row.newKeys !== undefined)
		faults.push(
			"a delegated draft is evidence with no keys, so it carries no unsureClass or newKeys",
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
	const { unsureClass, newKeys, confirmed: _, ...rest } = row;
	const draft = { ...rest, confirmed: true };
	if (!isDraftEntry(draft)) return draftFaults(draft);
	return {
		line,
		draft,
		unsureClass: unsureClass === true,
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

function flagsOf(r: DraftRow): string[] {
	if (r.draft.kind === "delegated") return [];
	return [
		r.draft.wordsKind === "founder-prose" ? "prose" : "",
		r.unsureClass ? "unsure class" : "",
		Object.keys(r.newKeys).length > 0 ? "new key" : "",
	].filter(Boolean);
}

function seededRandom(seed: number): () => number {
	let a = seed >>> 0;
	return () => {
		a = (a + 0x6d_2b_79_f5) >>> 0;
		let t = a;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
	};
}

function sample<T>(items: readonly T[], k: number, rand: () => number) {
	const pool = [...items];
	const picked: T[] = [];
	while (picked.length < k && pool.length > 0)
		picked.push(...pool.splice(Math.floor(rand() * pool.length), 1));
	return new Set(picked);
}

const NO_KEY = "no key";
const groupOf = (r: DraftRow) => r.draft.keys[0] ?? NO_KEY;
const groupRank = (g: string) => (g === NO_KEY ? 1 : 0);

const grouped = (rows: readonly DraftRow[]) =>
	[...rows].sort(
		(a, b) =>
			groupRank(groupOf(a)) - groupRank(groupOf(b)) ||
			groupOf(a).localeCompare(groupOf(b)),
	);

interface BatchItem {
	item: number;
	line: number;
	why: string[];
}

export interface Batch {
	digest: string;
	seed: number;
	items: BatchItem[];
}

const isBatchItem = (v: unknown): v is BatchItem =>
	isObject(v) &&
	typeof v.item === "number" &&
	typeof v.line === "number" &&
	isStrings(v.why);

export function parseBatch(text: string): Batch | null {
	let v: unknown;
	try {
		v = JSON.parse(text);
	} catch {
		return null;
	}
	return isObject(v) &&
		typeof v.digest === "string" &&
		typeof v.seed === "number" &&
		Array.isArray(v.items) &&
		v.items.every(isBatchItem)
		? { digest: v.digest, seed: v.seed, items: v.items }
		: null;
}

export const SPOT_CHECK = "spot-check";

function pickBatch(rows: readonly DraftRow[], seed: number): BatchItem[] {
	const rulings = rows.filter((r) => r.draft.kind === "ruling");
	const plain = rulings.filter((r) => flagsOf(r).length === 0);
	const spot = sample(
		plain,
		Math.ceil(plain.length / SPOT_CHECK_ONE_IN),
		seededRandom(seed),
	);
	const picked = rulings.filter((r) => flagsOf(r).length > 0 || spot.has(r));
	return grouped(picked).map((r, i) => ({
		item: i + 1,
		line: r.line,
		why: flagsOf(r).length > 0 ? flagsOf(r) : [SPOT_CHECK],
	}));
}

export const buildBatch = (
	draftsText: string,
	rows: readonly DraftRow[],
	seed: number,
): Batch => ({
	digest: digestOf(draftsText),
	seed,
	items: pickBatch(rows, seed),
});

function renderItem(n: number, r: DraftRow, why: string) {
	const d = r.draft;
	const fresh = Object.entries(r.newKeys).map(
		([k, syns]) => `${k} = ${syns.join(" | ")}`,
	);
	return [
		`${n}. ${d.statement}`,
		`   - class: ${d.class}${d.wordsKind ? ` · words: ${d.wordsKind}` : ""}`,
		`   - keys: ${d.keys.join(", ") || "none"}${fresh.length > 0 ? ` (new: ${fresh.join("; ")})` : ""}`,
		`   - source: ${d.source}`,
		`   - ${why}`,
	].join("\n");
}

function renderGroups(picked: { n: number; r: DraftRow; why: string }[]) {
	const out: string[] = [];
	let group: string | null = null;
	for (const { n, r, why } of picked) {
		if (groupOf(r) !== group) {
			group = groupOf(r);
			out.push(`## ${group}`, "");
		}
		out.push(renderItem(n, r, why), "");
	}
	return out.join("\n");
}

export function renderBatch(rows: readonly DraftRow[], items: BatchItem[]) {
	const at = new Map(rows.map((r) => [r.line, r]));
	return renderGroups(
		items.flatMap(({ item, line, why }) => {
			const r = at.get(line);
			return r ? [{ n: item, r, why: `picked: ${why.join(", ")}` }] : [];
		}),
	);
}

export const renderFullReview = (rows: readonly DraftRow[]) =>
	renderGroups(
		grouped(rows.filter((r) => r.draft.kind === "ruling")).map((r, i) => ({
			n: i + 1,
			r,
			why: `flags: ${flagsOf(r).join(", ") || "none"}`,
		})),
	);

export function verdictFaults(
	batch: Batch,
	errors: readonly number[],
	confirmed: readonly number[],
): { fullReview: boolean; faults: string[] } {
	const at = new Map(batch.items.map((i) => [i.item, i]));
	const isSpot = (n: number) => at.get(n)?.why.includes(SPOT_CHECK) === true;
	const faults = [...errors, ...confirmed]
		.filter((n) => !at.has(n))
		.map((n) => `item ${n} is not in the batch`);
	if (errors.some(isSpot)) return { fullReview: true, faults };
	for (const n of errors.filter((x) => at.has(x)))
		faults.push(
			`item ${n} is flagged, not a spot-check: correct its draft and run batch again`,
		);
	for (const n of confirmed.filter(isSpot))
		faults.push(
			`item ${n} is a spot-check: an unflagged draft stands as drafted, so there is nothing to confirm`,
		);
	return { fullReview: false, faults };
}

export function backfillPlan(
	rows: readonly DraftRow[],
	batch: Batch,
	confirmed: readonly number[],
	watermark: Plan["watermark"],
): Plan {
	const lines = new Set(
		batch.items.filter((i) => confirmed.includes(i.item)).map((i) => i.line),
	);
	return {
		drafts: rows.map((r) => ({
			...r.draft,
			confirmed: flagsOf(r).length === 0 || lines.has(r.line),
		})),
		newKeys: Object.assign({}, ...rows.map((r) => r.newKeys)),
		watermark,
	};
}
