import { canonicalJson } from "./canonical-json.js";
import { orFallback } from "./caught.js";
import { CORE_DOCS } from "./core-docs.js";
import {
	type DelegatedRow,
	duplicateIds,
	parseDelegated,
} from "./delegated-ledger.mts";
import { isStrings } from "./json-shape.mts";
import { parseJsonl } from "./jsonl.js";
import { escapeRe } from "./regex-group.mts";
import {
	anchorFor,
	anchorIdsIn,
	withoutAnchors,
} from "./ruling-anchor-token.mts";
import type { NonPass, RulingOutcome } from "./ruling-check-log.mts";
import { byId, DASH, EFFECTS, type Register } from "./rulings.mts";
import {
	ANCHORS_REL,
	DELEGATED_REL,
	ID,
	ID_FORM,
	ID_SOURCE,
	REGISTER_REL,
} from "./rulings-paths.mts";
import { scriptPath } from "./script-path.js";

export type Side = "head" | "index";
type Read = (side: Side, file: string) => string;

interface AnchorInputs {
	diff: string;
	message: string;
	head: Register;
	staged: Register;
	override: ReadonlySet<string>;
	read: Read;
}

interface AnchorVerdict {
	refusals: string[];
	reports: string[];
	nonPasses: NonPass[];
	checked: number;
}

interface FileDiff {
	file: string;
	removed: string[];
	added: string[];
}

interface Broken {
	where: string;
	ids: string[];
	kind: "line" | "row";
}

interface Resolved {
	outcome: RulingOutcome;
	why?: string;
}

interface Context {
	inputs: AnchorInputs;
	supersedes: ReadonlyMap<string, string>;
	addedIds: ReadonlySet<string>;
	rowIds: ReadonlySet<string>;
	ledger: readonly DelegatedRow[];
	known: (id: string) => boolean;
}

type TieRow = { path: string; ids: string[] } & (
	| { text: string }
	| { pointer: string }
);

const HUNK = /^@@ /;
const DIFF_HEAD = /^diff --git /;

function headerPath(line: string, cur: FileDiff, oldPath: string): string {
	if (line.startsWith("--- ")) return line.slice(4).replace(/^a\//, "");
	if (line.startsWith("+++ ")) {
		const next = line.slice(4);
		cur.file = next === "/dev/null" ? oldPath : next.replace(/^b\//, "");
	}
	return oldPath;
}

function addBodyLine(line: string, cur: FileDiff): void {
	if (line.startsWith("-")) cur.removed.push(line.slice(1));
	else if (line.startsWith("+")) cur.added.push(line.slice(1));
}

function parseStagedDiff(diff: string): FileDiff[] {
	const files: FileDiff[] = [];
	let cur: FileDiff | null = null;
	let inHunk = false;
	let oldPath = "";
	for (const line of diff.split("\n")) {
		if (DIFF_HEAD.test(line)) {
			cur = { file: "", removed: [], added: [] };
			files.push(cur);
			inHunk = false;
			oldPath = "";
		} else if (!cur || HUNK.test(line)) inHunk = cur !== null;
		else if (inHunk) addBodyLine(line, cur);
		else oldPath = headerPath(line, cur, oldPath);
	}
	return files;
}

const normalise = (line: string) => line.trim().replace(/\s+/g, " ");

const SUPERSEDES = new RegExp(
	String.raw`^Supersedes:\s*(${ID_SOURCE})\s*->\s*(${ID_SOURCE})\s*$`,
	"gim",
);

function supersessions(message: string): Map<string, string> {
	const out = new Map<string, string>();
	for (const m of message.matchAll(SUPERSEDES))
		if (m[1] && m[2]) out.set(m[1], m[2]);
	return out;
}

const EFFECT = `(?:${EFFECTS.join("|")})`;

const isDeparted = (message: string, id: string) =>
	new RegExp(
		String.raw`(?<![\w-])${escapeRe(id)}\s+departed\s+from\s+its\s+means\s+${DASH}\s+${EFFECT}:\s*\S`,
	).test(message);

const MISSING = Symbol("missing");
const ARRAY_INDEX = /^(0|[1-9]\d*)$/;

function step(at: unknown, key: string): unknown {
	if (Array.isArray(at) && ARRAY_INDEX.test(key)) return at[Number(key)];
	if (at !== null && typeof at === "object" && Object.hasOwn(at, key))
		return (at as Record<string, unknown>)[key];
	return undefined;
}

function valueAt(doc: unknown, pointer: string): unknown {
	let at: unknown = doc;
	for (const raw of pointer.split("/").slice(1)) {
		at = step(at, raw.replace(/~1/g, "/").replace(/~0/g, "~"));
		if (at === undefined) return MISSING;
	}
	return at;
}

const canonical = (v: unknown): string =>
	v === MISSING ? "<missing>" : (canonicalJson(v, true) ?? "undefined");

const parseJson = (text: string): unknown =>
	orFallback((): unknown => JSON.parse(text), undefined);

const lineIds = (line: string) =>
	new Set(anchorIdsIn(line).filter((id) => ID.test(id)));

const unanchored = (line: string) => normalise(withoutAnchors(line));

interface RemovedLine {
	where: string;
	key: string;
	ids: string[];
	lost: string[] | null;
}

type Score = (twin: ReadonlySet<string>, ids: readonly string[]) => number;

const shared = (twin: ReadonlySet<string>, ids: readonly string[]) =>
	ids.filter((id) => twin.has(id)).length;

const PASSES: readonly Score[] = [
	(t, ids) => (t.size === ids.length && shared(t, ids) === ids.length ? 0 : -1),
	(t, ids) => (shared(t, ids) === ids.length ? 1 / t.size : -1),
	shared,
];

function bestTwin(
	pool: readonly ReadonlySet<string>[],
	line: RemovedLine,
	score: Score,
) {
	let best = -1;
	let top = -1;
	pool.forEach((t, i) => {
		const s = score(t, line.ids);
		if (s > top) [best, top] = [i, s];
	});
	return best;
}

function brokenLines(files: readonly FileDiff[]): Broken[] {
	const unclaimed = new Map<string, Set<string>[]>();
	for (const a of files.flatMap((f) => f.added)) {
		const k = unanchored(a);
		unclaimed.set(k, [...(unclaimed.get(k) ?? []), lineIds(a)]);
	}
	const removed: RemovedLine[] = files.flatMap((f) =>
		f.removed
			.map((r) => ({
				where: `${f.file}: \`${normalise(r)}\``,
				key: unanchored(r),
				ids: [...lineIds(r)],
				lost: null,
			}))
			.filter((r) => r.ids.length > 0),
	);
	for (const score of PASSES)
		for (const r of removed) {
			const pool = unclaimed.get(r.key);
			if (r.lost || !pool) continue;
			const at = bestTwin(pool, r, score);
			const [twin] = at < 0 ? [] : pool.splice(at, 1);
			if (twin) r.lost = r.ids.filter((id) => !twin.has(id));
		}
	return removed.flatMap(({ where, ids, lost }) => {
		const gone = lost ?? ids;
		return gone.length > 0 ? [{ where, ids: gone, kind: "line" as const }] : [];
	});
}

const malformed = (files: readonly FileDiff[]) =>
	files.flatMap((f) =>
		f.added.flatMap((a) =>
			anchorIdsIn(a)
				.filter((id) => !ID.test(id))
				.map((id) => ({ id, file: f.file })),
		),
	);

const ROW_KEYS = new Set(["path", "text", "pointer", "ids"]);

const idsFault = (ids: unknown) =>
	isStrings(ids) && ids.length > 0 && ids.every((id) => ID.test(id))
		? null
		: `ids must be a non-empty list, each ${ID_FORM}`;

function rowFault(o: Record<string, unknown>) {
	const extra = Object.keys(o).filter((k) => !ROW_KEYS.has(k));
	if (extra.length > 0) return `unknown field(s) ${extra.join(", ")}`;
	if (typeof o.path !== "string" || o.path === "")
		return "path must be a repo path";
	if ("text" in o === "pointer" in o)
		return "a row carries exactly one of text and pointer";
	if ("text" in o && (typeof o.text !== "string" || normalise(o.text) === ""))
		return "text must be the line's non-blank text";
	if (
		"pointer" in o &&
		(typeof o.pointer !== "string" || !o.pointer.startsWith("/"))
	)
		return 'pointer must be a JSON Pointer starting "/"';
	return idsFault(o.ids);
}

const toTie = (o: Record<string, unknown>): TieRow => {
	const base = { path: String(o.path), ids: o.ids as string[] };
	return typeof o.pointer === "string"
		? { ...base, pointer: o.pointer }
		: { ...base, text: normalise(String(o.text)) };
};

export function parseTies(text: string): { rows: TieRow[]; faults: string[] } {
	const parsed = parseJsonl(text);
	const faults = parsed.bad.map(
		(n) => `${ANCHORS_REL} line ${n}: not a JSON object`,
	);
	const rows: TieRow[] = [];
	for (const { row, line } of parsed.entries) {
		const fault = rowFault(row); // ruling:R8211-1
		if (fault) faults.push(`${ANCHORS_REL} line ${line}: ${fault}`);
		else rows.push(toTie(row));
	}
	return { rows, faults };
}

const rowWords = (r: TieRow) =>
	"pointer" in r
		? { field: "pointer", thing: "value" }
		: { field: "text", thing: "line" };

const rowLabel = (r: TieRow) =>
	"pointer" in r ? `${r.path}#${r.pointer}` : `${r.path}: \`${r.text}\``;

function tieOf(read: Read, side: Side, r: TieRow): string {
	return "pointer" in r
		? `value ${canonical(valueAt(parseJson(read(side, r.path)), r.pointer))}`
		: `text ${r.text}`;
}

const countLine = (body: string, line: string) =>
	body.split("\n").filter((l) => normalise(l) === line).length;

function foundAt(body: string, r: TieRow, wanted: number): number {
	if ("pointer" in r)
		return valueAt(parseJson(body), r.pointer) === MISSING ? 0 : wanted;
	return countLine(body, r.text);
}

function absentRows(
	read: Read,
	side: Side,
	rows: readonly TieRow[],
): Set<TieRow> {
	const groups = new Map<string, TieRow[]>();
	for (const r of rows) {
		const k = `${r.path}\n${"pointer" in r ? r.pointer : `\n${r.text}`}`;
		groups.set(k, [...(groups.get(k) ?? []), r]);
	}
	const out = new Set<TieRow>();
	for (const g of groups.values()) {
		const [r] = g;
		if (!r) continue;
		if (foundAt(read(side, r.path), r, g.length) < g.length)
			for (const x of g) out.add(x);
	}
	return out;
}

interface Slot {
	row: TieRow;
	tie: string;
	gained: boolean;
}

const spot = (r: TieRow) =>
	"pointer" in r ? `${r.path}#${r.pointer}` : r.path;

function gainedTie(read: Read, r: TieRow, tie: string): boolean {
	if ("pointer" in r) return tieOf(read, "head", r) !== tie;
	return (
		countLine(read("head", r.path), r.text) <
		countLine(read("index", r.path), r.text)
	);
}

function matchTies(
	read: Read,
	head: readonly TieRow[],
	staged: readonly TieRow[],
): { lost: Map<TieRow, string[]>; matched: Set<TieRow> } {
	const slots: Slot[] = staged.map((row) => {
		const tie = tieOf(read, "index", row);
		return { row, tie, gained: gainedTie(read, row, tie) };
	});
	const taken = new Map<string, Set<Slot>>();
	const lost = new Map<TieRow, string[]>();
	const matched = new Set<TieRow>();
	for (const h of head) {
		const t = tieOf(read, "head", h);
		for (const id of h.ids) {
			const used = taken.get(id) ?? new Set<Slot>();
			const open = slots.filter(
				(s) => !used.has(s) && s.tie === t && s.row.ids.includes(id),
			);
			const slot =
				open.find((s) => spot(s.row) === spot(h)) ?? open.find((s) => s.gained);
			if (slot) {
				used.add(slot);
				taken.set(id, used);
				matched.add(slot.row);
			} else lost.set(h, [...(lost.get(h) ?? []), id]);
		}
	}
	return { lost, matched };
}

interface RowFaults {
	broken: Broken[];
	stale: TieRow[];
	left: TieRow[];
	staleBefore: TieRow[];
}

const hasSameIds = (a: TieRow, b: TieRow) =>
	a.ids.length === b.ids.length && a.ids.every((id) => b.ids.includes(id));

function brokenRows(
	read: Read,
	head: readonly TieRow[],
	staged: readonly TieRow[],
): RowFaults {
	const out: RowFaults = { broken: [], stale: [], left: [], staleBefore: [] };
	const { lost, matched } = matchTies(read, head, staged);
	const headRowsAbsent = absentRows(read, "head", head);
	for (const [h, ids] of lost) {
		const retied =
			headRowsAbsent.has(h) &&
			staged.some(
				(s) => !matched.has(s) && s.path === h.path && hasSameIds(s, h),
			);
		if (!retied)
			out.broken.push({
				where: `${rowLabel(h)} (${ANCHORS_REL})`,
				ids,
				kind: "row",
			});
	}
	const headIds = new Set(head.flatMap((r) => r.ids));
	const stagedRowsAbsentAtHead = absentRows(read, "head", staged);
	for (const s of absentRows(read, "index", staged)) {
		if (!matched.has(s) || s.ids.some((id) => !headIds.has(id)))
			out.stale.push(s);
		else if (stagedRowsAbsentAtHead.has(s)) out.staleBefore.push(s);
		else out.left.push(s);
	}
	return out;
}

function registerSupersessionWhy(
	inputs: AnchorInputs,
	old: string,
	next: string,
): string | null {
	if (byId(inputs.staged, old))
		return `the staged ${REGISTER_REL} still holds ${old}`;
	const succ = byId(inputs.staged, next);
	return succ?.supersedes?.includes(old)
		? null
		: `the staged ${REGISTER_REL} holds no ${next} naming ${old} in supersedes`;
}

function supersessionWhy(
	ctx: Context,
	old: string,
	next: string,
	kind: Broken["kind"],
): string | null {
	if (kind === "line" && !ctx.addedIds.has(next))
		return `no staged added line carries ${anchorFor(next)}`;
	if (kind === "row" && !ctx.rowIds.has(next))
		return `no staged ${ANCHORS_REL} row carries ${next}`;
	if (byId(ctx.inputs.head, old))
		return registerSupersessionWhy(ctx.inputs, old, next);
	const names = (e: { id: string; supersedes?: string[] } | undefined) =>
		e?.id === next && (e.supersedes ?? []).includes(old);
	if (ctx.ledger.some(names) || names(byId(ctx.inputs.staged, next)))
		return null;
	return `${old} is a delegated decision's id, and neither the staged ${DELEGATED_REL} nor the staged ${REGISTER_REL} holds a ${next} naming it in supersedes`;
}

const unresolved = (id: string) =>
	`${id} resolves in neither ${REGISTER_REL} nor ${DELEGATED_REL}: run \`node ${scriptPath("backfill-delegated-ids.mts")} --write\` to give it its row, or, where it names no decision, ask the founder for WFC_RULING_EDIT=${id}`;

function resolve(
	ctx: Context,
	id: string,
	kind: Broken["kind"],
): Resolved | null {
	const { inputs } = ctx;
	if (inputs.override.has(id)) return { outcome: "override" };
	const next = ctx.supersedes.get(id);
	if (next) {
		const why = supersessionWhy(ctx, id, next, kind);
		return why === null
			? { outcome: "superseded" }
			: {
					outcome: "refused",
					why: `Supersedes: ${id} -> ${next} does not hold: ${why}`,
				};
	}
	if (!ctx.known(id)) return { outcome: "refused", why: unresolved(id) };
	const entry = byId(inputs.head, id);
	if (entry?.pick === "recommended" && isDeparted(inputs.message, id))
		return { outcome: "departed" };
	return { outcome: "refused" };
}

function judge(
	ctx: Context,
	b: Broken,
): { nonPasses: NonPass[]; refusal: string | null } {
	const byOutcome = new Map<RulingOutcome, string[]>();
	const whys: string[] = [];
	for (const id of b.ids) {
		const r = resolve(ctx, id, b.kind);
		if (!r) continue;
		byOutcome.set(r.outcome, [...(byOutcome.get(r.outcome) ?? []), id]);
		if (r.why) whys.push(r.why);
	}
	const nonPasses = [...byOutcome].map(([outcome, ids]) => ({ ids, outcome }));
	const refused = byOutcome.get("refused");
	if (!refused) return { nonPasses, refusal: null };
	const what =
		b.kind === "line"
			? "it has no unchanged twin among the staged added lines: its value changed, its anchor dropped, or it was deleted"
			: "no staged row ties its ids to that unchanged line or value: the line or value changed, the row changed or was dropped, or the line left the row's path";
	const extra = whys.length > 0 ? `; ${whys.join("; ")}` : "";
	return {
		nonPasses,
		refusal: `${b.where} — governed by ${refused.join(", ")}, ${what}${extra}`,
	};
}

function memo(read: Read): Read {
	const cache = new Map<string, string>();
	return (side, file) => {
		const k = `${side}:${file}`;
		const hit = cache.get(k);
		if (hit !== undefined) return hit;
		const text = read(side, file);
		cache.set(k, text);
		return text;
	};
}

export function anchorVerdict(inputs: AnchorInputs): AnchorVerdict {
	const read = memo(inputs.read);
	const files = parseStagedDiff(inputs.diff).filter(
		(f) => !CORE_DOCS.includes(f.file),
	);
	const bad = malformed(files);
	const head = parseTies(read("head", ANCHORS_REL)).rows;
	const staged = parseTies(read("index", ANCHORS_REL));
	const rows = brokenRows(read, head, staged.rows); // ruling:R8211-1
	const ledger = {
		head: parseDelegated(read("head", DELEGATED_REL)).rows,
		staged: parseDelegated(read("index", DELEGATED_REL)),
	};
	const stagedIds = new Set([
		...inputs.staged.entries.map((e) => e.id),
		...ledger.staged.rows.map((r) => r.id),
	]);
	const knownIds = new Set([
		...stagedIds,
		...inputs.head.entries.map((e) => e.id),
		...ledger.head.map((r) => r.id),
	]);
	const headRowIds = new Set(head.flatMap((r) => r.ids));
	const unknownAdded = [
		...new Set([
			...files.flatMap((f) => f.added.flatMap((a) => [...lineIds(a)])),
			...staged.rows.flatMap((r) => r.ids).filter((id) => !headRowIds.has(id)),
		]),
	].filter((id) => !stagedIds.has(id) && !inputs.override.has(id));
	const dupes = duplicateIds(
		inputs.staged.entries.map((e) => e.id),
		ledger.staged.rows,
	);
	const refusals = [
		...bad.map(
			({ id, file }) =>
				`${file}: \`${anchorFor(id)}\` is not an anchor; an anchor is ruling:${ID_FORM}`,
		),
		...staged.faults,
		...ledger.staged.faults,
		...unknownAdded.map(
			(id) =>
				`\`${anchorFor(id)}\` is added, and the staged ${REGISTER_REL} and ${DELEGATED_REL} hold no ${id}: record the ruling or delegated decision first, and commit its row with the anchor`,
		),
		...dupes.map(
			(id) =>
				`${id} is minted twice across ${REGISTER_REL} and ${DELEGATED_REL}: re-record the later one, which mints the next free id`,
		),
		...rows.stale.map(
			(r) =>
				`${rowLabel(r)} — a new ${ANCHORS_REL} row whose ${"pointer" in r ? "pointer names no value" : "line does not occur"} at its path`,
		),
	];
	refusals.push(
		...rows.left.map(
			(r) =>
				`${rowLabel(r)} (${ANCHORS_REL}; no longer at its path) — governed by ${r.ids.join(", ")}: this commit took its line away, so in this commit set the row's text to the line's new text (or its path to the file the line moved to), or drop the row`,
		),
	);
	const badIds = [
		...bad.map((b) => b.id),
		...unknownAdded,
		...[...rows.stale, ...rows.left].flatMap((r) => r.ids),
	];
	const nonPasses: NonPass[] =
		badIds.length > 0 ? [{ ids: badIds, outcome: "refused" }] : [];
	const ctx: Context = {
		inputs,
		supersedes: supersessions(inputs.message),
		addedIds: new Set(files.flatMap((f) => f.added.flatMap(anchorIdsIn))),
		rowIds: new Set(staged.rows.flatMap((r) => r.ids)),
		ledger: ledger.staged.rows,
		known: (id) => knownIds.has(id),
	};
	let checked = 0;
	for (const b of [...brokenLines(files), ...rows.broken]) {
		const judged = judge(ctx, b);
		if (judged.nonPasses.length > 0) checked++;
		nonPasses.push(...judged.nonPasses);
		if (judged.refusal) refusals.push(judged.refusal);
	}
	const reports = rows.staleBefore.map((r) => {
		const { field, thing } = rowWords(r);
		return `${rowLabel(r)} (${ANCHORS_REL}) — governed by ${r.ids.join(", ")}, already absent at its path before this commit: set its ${field} to the ${thing} it anchors`;
	});
	return { refusals, reports, nonPasses, checked };
}
