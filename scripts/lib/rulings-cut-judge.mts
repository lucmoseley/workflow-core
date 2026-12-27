import { isObject } from "./json-shape.mts";
import { entryAt } from "./list-entry.mts";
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
	point: string;
	reason: string;
	stakes?: Stakes;
}

export interface Pair {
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

const withStakes = (raw: unknown) => {
	const stakes = asStakes(raw);
	return stakes ? { stakes } : {};
};

export function asVerdict(row: Record<string, unknown>): Verdict | null {
	const { id, keep, pick, point, reason } = row;
	if (typeof id !== "string" || typeof keep !== "boolean") return null;
	if (pick !== "recommended" && pick !== "deliberate") return null;
	return {
		id,
		keep,
		pick,
		point: typeof point === "string" ? point : "",
		reason: typeof reason === "string" ? reason : "",
		...withStakes(row.stakes),
	};
}

const URL_REF =
	/github\.com\/([^/\s]+)\/([^/\s]+)\/issues\/(\d+)(?:#issuecomment-(\d+))?/;
const SHORT_REF = /(?<![\w./-])([\w.-]+)#(\d+)/;
const QUESTION = /\bQ([1-9]\d*)\b/;
// guess, workflow-core#8176
const MAX_COMMENT_CHARS = 12_000;
// guess, workflow-core#8218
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

const parseAskedQuestions = (body: string) =>
	new Set(
		body
			.split("\n")
			.map(roundNumber)
			.filter((n) => n !== null)
			.map(Number),
	);

function lastAsking(
	comments: Thread["comments"],
	from: number,
	matches: (asked: Set<number>) => boolean,
): number {
	return comments
		.slice(0, from + 1)
		.findLastIndex((c) => matches(parseAskedQuestions(c.body)));
}

const asksAny = (asked: Set<number>) => asked.size > 0;

type RoundSpan =
	| { kind: "round"; start: number; cited: number }
	| { kind: "unasked"; cited: number };

function roundSpan(thread: Thread, ref: SourceRef): RoundSpan | null {
	const { comments } = thread;
	const cited = ref.commentId
		? comments.findIndex((c) =>
				c.html_url.endsWith(`#issuecomment-${ref.commentId}`),
			)
		: -1;
	const holdsQuestion = (asked: Set<number>) =>
		ref.question === null ? asksAny(asked) : asked.has(ref.question);
	if (cited >= 0) {
		const asked = lastAsking(comments, cited, holdsQuestion);
		const start = asked >= 0 ? asked : lastAsking(comments, cited, asksAny);
		return start >= 0
			? { kind: "round", start, cited }
			: { kind: "unasked", cited };
	}
	const start = lastAsking(comments, comments.length - 1, holdsQuestion);
	return start >= 0 ? { kind: "round", start, cited: start } : null;
}

export function sourceRound(thread: Thread, ref: SourceRef): string {
	const span = roundSpan(thread, ref);
	if (!span) return `Issue body:\n${clip(thread.body)}`;
	const { comments } = thread;
	const start = span.kind === "round" ? span.start : span.cited;
	const opening = entryAt(comments, start, "the round's opening comment");
	const roundAsks = parseAskedQuestions(opening.body);
	const after = comments.slice(span.cited + 1);
	const next = after.findIndex((c) =>
		[...parseAskedQuestions(c.body)].some((q) => !roundAsks.has(q)),
	);
	const throughNextRound = next < 0 ? after : after.slice(0, next + 1);
	const replies = [
		...comments.slice(start + 1, span.cited + 1),
		...(span.kind === "round" && span.start === span.cited
			? throughNextRound
			: throughNextRound.slice(0, MAX_AFTER_CITED)),
	];
	const head =
		span.kind === "round"
			? "Round"
			: "Cited comment (no comment before it in the thread asks the question)";
	return [
		`${head} (${opening.html_url}):\n${clip(opening.body)}`,
		...replies.map((c) => `Reply (${c.html_url}):\n${clip(c.body)}`),
	].join("\n\n");
}

const BAR = `The register keeps only binding founder rulings. An entry is binding where it records his own words, or an option he accepted that settles a house decision. A house decision is a choice research cannot make because it turns on something only the founder holds: the business's goals and limits, a fact about his world, his own preference, or which point to take on a curve research has measured. A choice of code structure, mechanism, file layout, check wiring or an implementation value is the session's own, so his yes to such an option settles no house decision, even when the round put it to him. A yes to an option that takes a point on a trade-off the round states in terms the founder can observe (cost, time, alerts, risk, what users see) settles a house decision and earns an entry, written as the point he took with no code in it; a yes to a mechanism whose round shows no such trade-off settles none.`; // ruling:R8209-1

const TRADE_OFF = (() => {
	const at = BAR.indexOf("A yes to an option");
	if (at < 0)
		throw new Error("BAR no longer holds R8209-1's trade-off sentence");
	return BAR.slice(at);
})();

const KEEP_TEST = `keep: true where the option he chose settles a house decision (a goal, limit, preference or fact of his, or a point he took on a trade-off the round states); false where it is a stock acceptance of an agent's recommendation on a mechanism or an implementation value.`;

const PICK_TEST = `pick: "recommended" where he took the option the round recommended and added no words of his own; "deliberate" where he took another option, or added words of his own that shape the choice. Where the round shows no recommendation, "deliberate".`;

export const JUDGE_PROMPT = `You judge entries of a project's rulings register, one by one, each with the round it was recorded from and the replies after it.

${BAR}

For each entry:
- ${KEEP_TEST}
- ${PICK_TEST}
- point: where you keep it because he took a point on a trade-off, the statement rewritten as that point, in plain words with no code, file or identifier in it; otherwise "".
- reason: one sentence naming what the chosen option settles.

Answer for every entry id given, and for no other.`; // ruling:R8207-1

const RESTORE_KEEP_TEST = `keep: true only where the round states an observable cost or gain (cost, time, alerts, risk, what users see) for the option he chose and for at least one rival; false where it states a stake on one side only, a bare "risk" or "simpler" with no concrete other side, or a trade-off you would have to infer.`; // ruling:R8353-1

const RESTORE_STAKES = `stakes: where keep is true, two quotes copied word for word from the round, never paraphrased or joined from separate places: chosen, the words stating the observable cost or gain of the option he chose; rival, the words stating it for a rival option. Otherwise both "".`; // ruling:R8352-1

export const RESTORE_PROMPT = `You re-read entries an earlier cut removed from a project's rulings register, one by one, each with the round it was recorded from and the replies after it. Each records an option the founder said yes to.

${TRADE_OFF}

For each entry:
- ${RESTORE_KEEP_TEST}
- ${PICK_TEST}
- point: where keep is true, the point he took, in plain words with no code, file or identifier in it; otherwise "".
- ${RESTORE_STAKES}
- reason: one sentence naming the trade-off and the point he took, or saying the round states none.

Answer for every entry id given, and for no other.`; // ruling:R8348-1

const CONTRADICTION_PROMPT =
	"You read a group of rulings register entries that share a subject key or a governed file. List each pair of entries that contradict: both cannot be followed at once, so following the later means breaking the earlier. Two entries on the same subject that both hold, or one that narrows or adds to the other without breaking it, do not contradict. Where you are in doubt, they do not contradict. Name each pair by its two ids and give one sentence on what cannot hold together.";

export const READER_PROMPT = `Read each statement below with the conversation it was taken from, and say whether it should be kept as one of the founder's binding rulings.

${BAR}

For each statement:
- ${KEEP_TEST}
- reason: one sentence naming the test it meets or fails.

Answer for every id given, and for no other.`;

export interface Side {
	keep: boolean;
	reason: string;
}

const TIE_PROMPT = `Readers disagreed on whether this entry of a project's rulings register should be kept. Each applied this bar:

${BAR}

and this test:
- ${KEEP_TEST}

Each reading is given below with the reason it gave. Decide which reading applies the test correctly to the round shown: answer decision "keep" or "remove", with one sentence naming the test the entry meets or fails. Answer "undecided" only where the round shown does not let you tell.`; // ruling:R8207-3

const TIE_POINT = `Where you keep it because he took a point on a trade-off, give point: the statement rewritten as that point, in plain words with no code, file or identifier in it; otherwise point "".`; // ruling:R8209-1

export function tiePrompt(
	entry: Row,
	round: string,
	sides: readonly Side[],
): string {
	const readings = sides
		.map(
			(s, i) =>
				`Reading ${i + 1}: ${s.keep ? "keep" : "remove"}, because: ${s.reason}`,
		)
		.join("\n");
	return `${TIE_PROMPT}\n${TIE_POINT}\n\n${entryBlock(entry, round)}\n\n${readings}`;
}

export const TIE_SCHEMA = {
	type: "object",
	additionalProperties: false,
	required: ["decision", "point", "reason"],
	properties: {
		decision: { enum: ["keep", "remove", "undecided"] },
		point: { type: "string" },
		reason: { type: "string" },
	},
};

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
				required: ["id", "keep", "pick", "point", "reason"],
				properties: {
					id: { type: "string" },
					keep: { type: "boolean" },
					pick: { enum: ["recommended", "deliberate"] },
					point: { type: "string" },
					reason: { type: "string" },
				},
			},
		},
	},
};

interface Stakes {
	chosen: string;
	rival: string;
}

export const RESTORE_SCHEMA = {
	...VERDICT_SCHEMA,
	properties: {
		verdicts: {
			type: "array",
			items: {
				...VERDICT_SCHEMA.properties.verdicts.items,
				required: [
					...VERDICT_SCHEMA.properties.verdicts.items.required,
					"stakes",
				],
				properties: {
					...VERDICT_SCHEMA.properties.verdicts.items.properties,
					stakes: {
						type: "object",
						additionalProperties: false,
						required: ["chosen", "rival"],
						properties: {
							chosen: { type: "string" },
							rival: { type: "string" },
						},
					},
				},
			},
		},
	},
};

// guess, workflow-core#8352
const MIN_STAKE_WORDS = 3;

const quoteForm = (s: string) =>
	s
		.replace(/\]\([^()\s]*\)/g, "")
		.replace(/[[\]]/g, "")
		.replace(/[*`_]/g, "")
		.replace(/[\u2018\u2019]/g, "'")
		.replace(/[\u201c\u201d]/g, '"')
		.replace(/\s+/g, " ")
		.trim()
		.toLowerCase();

function asStakes(v: unknown): Stakes | null {
	if (!isObject(v)) return null;
	const { chosen, rival } = v;
	return typeof chosen === "string" && typeof rival === "string"
		? { chosen, rival }
		: null;
}

const isWordChar = (c: string | undefined) => !!c && /[\p{L}\p{N}]/u.test(c);

function inWholeWords(text: string, quote: string): boolean {
	for (let at = text.indexOf(quote); at >= 0; at = text.indexOf(quote, at + 1))
		if (!isWordChar(text[at - 1]) && !isWordChar(text[at + quote.length]))
			return true;
	return false;
}

function stakesHold(stakes: Stakes | undefined, round: string): boolean {
	if (!stakes) return false;
	const text = quoteForm(round);
	const [chosen, rival] = [quoteForm(stakes.chosen), quoteForm(stakes.rival)];
	const quoted = (q: string) =>
		(q.split(" ").length >= MIN_STAKE_WORDS || /\d\D|\D\d/.test(q)) &&
		inWholeWords(text, q);
	if (chosen.includes(rival) || rival.includes(chosen)) return false;
	return quoted(chosen) && quoted(rival) && chosen !== rival; // ruling:R8352-1
}

export function quoteChecked(
	verdicts: readonly Verdict[],
	rounds: ReadonlyMap<string, string>,
): (Verdict & { judgeKeep: boolean })[] {
	return verdicts.map((v) => {
		const held = stakesHold(v.stakes, rounds.get(v.id) ?? "");
		return { ...v, keep: v.keep && held, judgeKeep: v.keep };
	});
}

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

export type EvidenceOrder = "statement-first" | "round-first";

export function entryBlock(
	e: Row,
	round: string,
	order: EvidenceOrder = "statement-first",
): string {
	const head = `--- Entry ${String(e.id)} (${String(e.date)}) ---`;
	const statement = `Statement: ${String(e.statement)}\nSource: ${String(e.source)}`;
	return order === "statement-first"
		? `${head}\n${statement}\n\n${round}`
		: `${head}\n${round}\n\n${statement}`;
}

export function batchPrompt(
	prompt: string,
	items: readonly { entry: Row; round: string }[],
	order: EvidenceOrder = "statement-first",
): string {
	const blocks = items.map((i) => entryBlock(i.entry, i.round, order));
	if (order === "round-first") blocks.reverse();
	return `${prompt}\n\n${blocks.join("\n\n")}`;
}

// guess, workflow-core#8176: ten entries keep one call near 30k characters of rounds
const BATCH_ENTRIES = 10;
// guess, workflow-core#8176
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

export function shardEntries<T extends { id?: unknown }>(
	accepted: readonly T[],
	done: ReadonlySet<string>,
	shard: number,
	of: number,
): T[] {
	return accepted
		.filter((_, i) => Math.floor(i / BATCH_ENTRIES) % of === shard)
		.filter((r) => !done.has(String(r.id)));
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
		if (typeof r.keep !== "boolean") continue;
		verdicts.push({
			id: String(r.id),
			keep: r.keep,
			pick: r.pick === "recommended" ? "recommended" : "deliberate",
			point: typeof r.point === "string" ? r.point : "",
			reason: String(r.reason ?? ""),
			...withStakes(r.stakes),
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

export function isLater(a: Row, b: Row): boolean {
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

export interface Kappa {
	n: number;
	kappa: number;
	low: number;
	high: number;
}

const Z95 = 1.959_964;

// Fleiss, Cohen and Everitt's large-sample error: https://doi.org/10.1037/h0028106
export function cohenKappa(
	pairs: readonly (readonly [boolean, boolean])[],
): Kappa {
	const n = pairs.length;
	const unmeasured = {
		n,
		kappa: Number.NaN,
		low: Number.NEGATIVE_INFINITY,
		high: Number.POSITIVE_INFINITY,
	};
	if (n === 0) return unmeasured;
	const share = (judge: boolean, reader: boolean) =>
		pairs.filter(([j, r]) => j === judge && r === reader).length / n;
	const tt = share(true, true);
	const tf = share(true, false);
	const ft = share(false, true);
	const ff = share(false, false);
	const judgeKeep = tt + tf;
	const judgeRemove = ft + ff;
	const readerKeep = tt + ft;
	const readerRemove = tf + ff;
	const pe = judgeKeep * readerKeep + judgeRemove * readerRemove;
	if (pe >= 1) return unmeasured;
	const kappa = (tt + ff - pe) / (1 - pe);
	const off = 1 - kappa;
	const variance =
		tt * (1 - (judgeKeep + readerKeep) * off) ** 2 +
		ff * (1 - (judgeRemove + readerRemove) * off) ** 2 +
		off ** 2 *
			(tf * (readerKeep + judgeRemove) ** 2 +
				ft * (readerRemove + judgeKeep) ** 2) -
		(kappa - pe * off) ** 2;
	const se = Math.sqrt(Math.max(variance, 0) / (n * (1 - pe) ** 2));
	return { n, kappa, low: kappa - Z95 * se, high: kappa + Z95 * se };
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
	kappa: Kappa;
}

export function judgePairs(
	removals: readonly string[],
	keeps: readonly string[],
	reader: ReadonlyMap<string, boolean>,
	only: (id: string) => boolean = () => true,
): [boolean, boolean][] {
	const pairs = (ids: readonly string[], judge: boolean) =>
		ids
			.filter((id) => only(id) && reader.has(id))
			.map((id): [boolean, boolean] => [judge, reader.get(id) === true]);
	return [...pairs(removals, false), ...pairs(keeps, true)];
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
		kappa: cohenKappa(judgePairs(removals, keeps, reader)),
	};
}

// guess, workflow-core#8173: 2 of 50, as a rate over however many removals were sampled
const REMOVAL_TOLERANCE = 2 / 50;
// ruled, workflow-core#8207 Q3
export const KAPPA_FLOOR = 0.667; // ruling:R8207-4

export const validationPasses = (
	a: Agreement,
	loadBearingRemoved: readonly string[],
): boolean =>
	a.removals.cameBackKeep.length <=
		Math.floor(REMOVAL_TOLERANCE * a.removals.sampled) &&
	a.kappa.low >= KAPPA_FLOOR &&
	loadBearingRemoved.length === 0 &&
	a.removals.unjudged.length + a.keeps.unjudged.length === 0;
// ruled, workflow-core#8207 Q3
export const SAMPLE_EACH = 100; // ruling:R8207-4
