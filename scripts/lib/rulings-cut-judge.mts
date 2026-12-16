import { isObject } from "./json-shape.mts";
import { roundNumber } from "./round-marker.js";
import { digestOf } from "./rulings.mts";
import { strings } from "./rulings-cut.mts";

type Row = Record<string, unknown>;

interface SourceRef {
	repo: string;
	issue: number;
	commentId: string | null;
	question: number | null;
}

export interface Thread {
	body: string;
	comments: { body: string; html_url: string }[];
}

export function asThread(v: unknown): Thread | null {
	if (!isObject(v) || typeof v.body !== "string" || !Array.isArray(v.comments))
		return null;
	const comments = v.comments.filter(
		(c): c is { body: string; html_url: string } =>
			isObject(c) &&
			typeof c.body === "string" &&
			typeof c.html_url === "string",
	);
	return comments.length === v.comments.length
		? { body: v.body, comments }
		: null;
}

export interface Verdict {
	id: string;
	keep: boolean;
	pick: "recommended" | "deliberate";
	reason: string;
}

interface Pair {
	a: string;
	b: string;
	reason: string;
}

export function asPair(v: unknown): Pair | null {
	if (!isObject(v)) return null;
	const { a, b, reason } = v;
	return typeof a === "string" && typeof b === "string"
		? { a, b, reason: typeof reason === "string" ? reason : "" }
		: null;
}

export function asVerdict(row: Record<string, unknown>): Verdict | null {
	const { id, keep, pick, reason } = row;
	if (typeof id !== "string" || typeof keep !== "boolean") return null;
	if (pick !== "recommended" && pick !== "deliberate") return null;
	return { id, keep, pick, reason: typeof reason === "string" ? reason : "" };
}

const URL_REF =
	/github\.com\/([^/\s]+)\/([^/\s]+)\/issues\/(\d+)(?:#issuecomment-(\d+))?/;
const SHORT_REF = /(?<![\w./-])([\w.-]+)#(\d+)/;
const QUESTION = /\bQ([1-9]\d*)\b/;
// guess, #8176
const MAX_COMMENT_CHARS = 12_000;
// guess, #8218: the replies through the cited comment, or to the next round where the round is cited, are never cut
const MAX_AFTER_CITED = 3; // ruling:R8218-1

export function sourceRef(source: string, owner: string): SourceRef | null {
	const q = QUESTION.exec(source);
	const question = q ? Number(q[1]) : null;
	const url = URL_REF.exec(source);
	if (url)
		return {
			repo: `${url[1]}/${url[2]}`,
			issue: Number(url[3]),
			commentId: url[4] ?? null,
			question,
		};
	const short = SHORT_REF.exec(source);
	if (!short) return null;
	return {
		repo: `${owner}/${short[1]}`,
		issue: Number(short[2]),
		commentId: null,
		question,
	};
}

const clip = (s: string) =>
	s.length > MAX_COMMENT_CHARS
		? `${s.slice(0, MAX_COMMENT_CHARS)}\n[… cut at ${MAX_COMMENT_CHARS} characters]`
		: s;

const asks = (body: string) =>
	new Set(
		body
			.split("\n")
			.map(roundNumber)
			.filter((n) => n !== null),
	);

function questionAt(
	comments: Thread["comments"],
	from: number,
	question: number | null,
): number {
	const back = (holds: (asked: Set<string>) => boolean) => {
		for (let i = from; i >= 0; i--)
			if (holds(asks(comments[i]?.body ?? ""))) return i;
		return -1;
	};
	const asked = question === null ? -1 : back((qs) => qs.has(String(question)));
	return asked >= 0 ? asked : back((qs) => qs.size > 0);
}

interface RoundSpan {
	start: number;
	cited: number;
	asked: boolean;
}

function roundSpan(thread: Thread, ref: SourceRef): RoundSpan | null {
	const { comments } = thread;
	const cited = ref.commentId
		? comments.findIndex((c) =>
				c.html_url.endsWith(`#issuecomment-${ref.commentId}`),
			)
		: -1;
	if (cited >= 0) {
		const start = questionAt(comments, cited, ref.question);
		return start >= 0
			? { start, cited, asked: true }
			: { start: cited, cited, asked: false };
	}
	const start = questionAt(comments, comments.length - 1, ref.question);
	return start >= 0 ? { start, cited: start, asked: true } : null;
}

/**
 * The question comment and every reply through the cited one. Where the round itself is cited, the replies after it run to the next round, opened by a comment asking a question the round did not ask; that comment is shown too, as an answer often opens the next round. Otherwise MAX_AFTER_CITED replies follow the cited one.
 */
export function sourceRound(thread: Thread, ref: SourceRef): string {
	const span = roundSpan(thread, ref);
	if (!span) return `Issue body:\n${clip(thread.body)}`;
	const { comments } = thread;
	const round = asks(comments[span.start]?.body ?? "");
	const after = comments.slice(span.cited + 1);
	const next = after.findIndex((c) =>
		[...asks(c.body)].some((q) => !round.has(q)),
	);
	const toNext = next < 0 ? after : after.slice(0, next + 1);
	const replies = [
		...comments.slice(span.start + 1, span.cited + 1),
		...(span.asked && span.cited === span.start
			? toNext
			: toNext.slice(0, MAX_AFTER_CITED)),
	];
	const head = span.asked
		? "Round"
		: "Cited comment (no comment before it in the thread asks the question)";
	return [
		`${head} (${comments[span.start]?.html_url}):\n${clip(comments[span.start]?.body ?? "")}`,
		...replies.map((c) => `Reply (${c.html_url}):\n${clip(c.body)}`),
	].join("\n\n");
}

const BAR = `The register keeps only binding founder rulings. An entry is binding where it records his own words, or an option he accepted that settles a house decision. A house decision is a choice research cannot make because it turns on something only the founder holds: the business's goals and limits, a fact about his world, his own preference, or which point to take on a curve research has measured. A choice of code structure, mechanism, file layout, check wiring or an implementation value is the session's own, so his yes to such an option settles no house decision, even when the round put it to him.`;

export const JUDGE_PROMPT = `You judge entries of a project's rulings register, one by one, each with the round it was recorded from and the replies after it.

${BAR}

For each entry:
- keep: true where the option he chose settles a house decision (a goal, limit, preference or fact of his); false where it is a stock acceptance of an agent's recommendation on an implementation value. Where you are in doubt, keep it.
- pick: "recommended" where he took the option the round recommended and added no words of his own; "deliberate" where he took another option, or added words of his own that shape the choice. Where the round shows no recommendation, "deliberate".
- reason: one sentence naming what the chosen option settles.

Answer for every entry id given, and for no other.`;

const CONTRADICTION_PROMPT =
	"You read a group of rulings register entries that share a subject key or a governed file. List each pair of entries that contradict: both cannot be followed at once, so following the later means breaking the earlier. Two entries on the same subject that both hold, or one that narrows or adds to the other without breaking it, do not contradict. Where you are in doubt, they do not contradict. Name each pair by its two ids and give one sentence on what cannot hold together.";

export const READER_PROMPT = `Read each statement below with the conversation it was taken from, and say whether it should be kept as one of the founder's binding rulings.

${BAR}

Answer keep true or false for every id given, with one sentence of reason.`;

export const VERDICT_SCHEMA = {
	type: "object",
	additionalProperties: false,
	required: ["verdicts"],
	properties: {
		verdicts: {
			type: "array",
			items: {
				type: "object",
				additionalProperties: false,
				required: ["id", "keep", "pick", "reason"],
				properties: {
					id: { type: "string" },
					keep: { type: "boolean" },
					pick: { enum: ["recommended", "deliberate"] },
					reason: { type: "string" },
				},
			},
		},
	},
};

export const READER_SCHEMA = {
	type: "object",
	additionalProperties: false,
	required: ["verdicts"],
	properties: {
		verdicts: {
			type: "array",
			items: {
				type: "object",
				additionalProperties: false,
				required: ["id", "keep", "reason"],
				properties: {
					id: { type: "string" },
					keep: { type: "boolean" },
					reason: { type: "string" },
				},
			},
		},
	},
};

export const PAIRS_SCHEMA = {
	type: "object",
	additionalProperties: false,
	required: ["pairs"],
	properties: {
		pairs: {
			type: "array",
			items: {
				type: "object",
				additionalProperties: false,
				required: ["a", "b", "reason"],
				properties: {
					a: { type: "string" },
					b: { type: "string" },
					reason: { type: "string" },
				},
			},
		},
	},
};

export const promptDigest = (prompt: string) => digestOf(prompt);

const entryBlock = (e: Row, round: string) =>
	`--- Entry ${String(e.id)} (${String(e.date)}) ---\nStatement: ${String(e.statement)}\nSource: ${String(e.source)}\n\n${round}`;

export function batchPrompt(
	prompt: string,
	items: readonly { entry: Row; round: string }[],
): string {
	return `${prompt}\n\n${items.map((i) => entryBlock(i.entry, i.round)).join("\n\n")}`;
}

// guess, #8176: ten entries keep one call near 30k characters of rounds
export const BATCH_ENTRIES = 10;
// guess, #8176
const BATCH_CHARS = 60_000;

export function batches<T extends { round: string }>(
	items: readonly T[],
): T[][] {
	const out: T[][] = [];
	let at: T[] = [];
	let chars = 0;
	for (const item of items) {
		if (
			at.length > 0 &&
			(at.length >= BATCH_ENTRIES || chars + item.round.length > BATCH_CHARS)
		) {
			out.push(at);
			at = [];
			chars = 0;
		}
		at.push(item);
		chars += item.round.length;
	}
	if (at.length > 0) out.push(at);
	return out;
}

export function parseVerdicts(
	reply: unknown,
	ids: readonly string[],
): { verdicts: Verdict[]; missing: string[] } {
	const rows =
		isObject(reply) && Array.isArray(reply.verdicts) ? reply.verdicts : [];
	const verdicts: Verdict[] = [];
	for (const r of rows) {
		if (!isObject(r) || !ids.includes(String(r.id))) continue;
		if (verdicts.some((v) => v.id === r.id)) continue;
		verdicts.push({
			id: String(r.id),
			keep: r.keep !== false,
			pick: r.pick === "recommended" ? "recommended" : "deliberate",
			reason: String(r.reason ?? ""),
		});
	}
	return {
		verdicts,
		missing: ids.filter((id) => !verdicts.some((v) => v.id === id)),
	};
}

const bindsFully = (e: Row) =>
	e.wordsKind !== "accepted-option" || e.pick !== "recommended";

const issueOrder = (id: string) => id.slice(1).split("-").map(Number);

function isLater(a: Row, b: Row): boolean {
	const da = String(a.date);
	const db = String(b.date);
	if (da !== db) return da > db;
	const [ia = 0, ka = 0] = issueOrder(String(a.id));
	const [ib = 0, kb = 0] = issueOrder(String(b.id));
	return ia === ib ? ka > kb : ia > ib;
}

export interface Resolved {
	overturned: { earlier: string; later: string; reason: string }[];
	founder: { earlier: string; later: string; reason: string }[];
}

export function resolvePairs(
	rows: readonly Row[],
	pairs: readonly Pair[],
): Resolved {
	const byId = new Map(rows.map((r) => [String(r.id), r]));
	const out: Resolved = { overturned: [], founder: [] };
	const seen = new Set<string>();
	for (const p of pairs) {
		const a = byId.get(p.a);
		const b = byId.get(p.b);
		if (!a || !b || p.a === p.b) continue;
		const [later, earlier] = isLater(a, b) ? [a, b] : [b, a];
		const key = `${String(earlier.id)}>${String(later.id)}`;
		if (seen.has(key)) continue;
		seen.add(key);
		const row = {
			earlier: String(earlier.id),
			later: String(later.id),
			reason: p.reason,
		};
		if (bindsFully(later) || !bindsFully(earlier)) out.overturned.push(row);
		else out.founder.push(row);
	}
	const gone = new Set(out.overturned.map((o) => o.earlier));
	out.founder = out.founder.filter(
		(f) => !gone.has(f.earlier) && !gone.has(f.later),
	);
	return out;
}

const fileOf = (g: string) => g.split("#")[0] ?? g;

export function subjectGroups(
	rows: readonly Row[],
): { subject: string; ids: string[] }[] {
	const groups = new Map<string, Set<string>>();
	const add = (subject: string, id: string) =>
		groups.set(subject, (groups.get(subject) ?? new Set()).add(id));
	for (const r of rows) {
		for (const k of strings(r.keys)) add(`key ${k}`, String(r.id));
		for (const g of strings(r.governs)) add(`path ${fileOf(g)}`, String(r.id));
	}
	return [...groups]
		.filter(([, ids]) => ids.size > 1)
		.map(([subject, ids]) => ({ subject, ids: [...ids].sort() }));
}

export function groupPrompt(rows: readonly Row[], subject: string): string {
	return `${CONTRADICTION_PROMPT}\n\nSubject: ${subject}\n\n${rows
		.map(
			(r) =>
				`${String(r.id)} (${String(r.date)}, ${r.wordsKind === "accepted-option" ? `accepted option, ${String(r.pick)} pick` : "his own words"}): ${String(r.statement)}`,
		)
		.join("\n")}`;
}

function seeded(seed: number) {
	let s = seed >>> 0;
	return () => {
		s = (s * 1_664_525 + 1_013_904_223) >>> 0;
		return s / 2 ** 32;
	};
}

export function sample<T>(items: readonly T[], n: number, seed: number): T[] {
	const rand = seeded(seed);
	const pool = [...items];
	for (let i = pool.length - 1; i > 0; i--) {
		const j = Math.floor(rand() * (i + 1));
		[pool[i], pool[j]] = [pool[j] as T, pool[i] as T];
	}
	return pool.slice(0, n);
}

interface Agreement {
	removals: {
		sampled: number;
		agreed: number;
		cameBackKeep: string[];
		unjudged: string[];
	};
	keeps: {
		sampled: number;
		agreed: number;
		cameBackRemove: string[];
		unjudged: string[];
	};
}

export function agreement(
	removals: readonly string[],
	keeps: readonly string[],
	reader: ReadonlyMap<string, boolean>,
): Agreement {
	const judged = (ids: readonly string[]) => ids.filter((id) => reader.has(id));
	const cameBackKeep = judged(removals).filter((id) => reader.get(id));
	const cameBackRemove = judged(keeps).filter((id) => !reader.get(id));
	return {
		removals: {
			sampled: removals.length,
			agreed: judged(removals).length - cameBackKeep.length,
			cameBackKeep,
			unjudged: removals.filter((id) => !reader.has(id)),
		},
		keeps: {
			sampled: keeps.length,
			agreed: judged(keeps).length - cameBackRemove.length,
			cameBackRemove,
			unjudged: keeps.filter((id) => !reader.has(id)),
		},
	};
}

// guess, #8173
const REMOVAL_TOLERANCE = 2;

export const validationPasses = (
	a: Agreement,
	loadBearingRemoved: readonly string[],
): boolean =>
	a.removals.cameBackKeep.length <= REMOVAL_TOLERANCE &&
	loadBearingRemoved.length === 0 &&
	a.removals.unjudged.length + a.keeps.unjudged.length === 0;
// guess, #8173
export const SAMPLE_EACH = 50;
