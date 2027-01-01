import { canonicalJson } from "./canonical-json.js";
import { orFallback } from "./caught.js";
import { CORE_DOCS } from "./core-docs.js";
import { type DelegatedRow, parseDelegated } from "./delegated-ledger.mts";
import { splitPointer } from "./json-pointer-lines.mts";
import { escapeRe } from "./regex-group.mts";
import {
	ANCHOR_HTML_COMMENTS,
	anchorFor,
	anchorIdsIn,
	isBareComment,
	isOwnLineAnchor,
	withoutAnchors,
	withoutTrailingComment,
} from "./ruling-anchor-token.mts";
import type { NonPass, RulingOutcome } from "./ruling-check-log.mts";
import { normalise, parseTies, type TieRow } from "./ruling-ties.mts";
import {
	byId,
	DASH,
	EFFECTS,
	isGoalOnlyBinding,
	parseStands,
	type Register,
} from "./rulings.mts";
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
	coreCopies?: readonly string[];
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
	removed: { text: string; at: number }[];
	added: string[];
	addedHunk: number[];
	hunks: number;
	headLine: number;
}

type Tie = "line" | "row";

interface Carrier {
	ids: ReadonlySet<string>;
	stoodFor: Map<string, { removedText: string; ties: Set<Tie> }>;
}

interface Broken {
	where: string;
	removedText: string;
	ids: string[];
	kind: "line" | "split" | "own-line" | "row";
	carriers: readonly Carrier[];
	noCarrierWhy: string;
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
	stands: ReturnType<typeof parseStands>;
	ledger: readonly DelegatedRow[];
	delegatedIds: ReadonlySet<string>;
	known: (id: string) => boolean;
}

const HUNK = /^@@ -(\d+)/;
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
	if (line.startsWith("+")) {
		cur.added.push(line.slice(1));
		cur.addedHunk.push(cur.hunks);
		return;
	}
	if (line.startsWith("-"))
		cur.removed.push({ text: line.slice(1), at: cur.headLine });
	cur.headLine++;
}

function openHunk(cur: FileDiff | null, line: string): boolean {
	if (!cur) return false;
	cur.hunks++;
	cur.headLine = Number(HUNK.exec(line)?.[1]);
	return true;
}

function parseStagedDiff(diff: string): FileDiff[] {
	const files: FileDiff[] = [];
	let cur: FileDiff | null = null;
	let inHunk = false;
	let oldPath = "";
	for (const line of diff.split("\n")) {
		if (DIFF_HEAD.test(line)) {
			cur = {
				file: "",
				removed: [],
				added: [],
				addedHunk: [],
				hunks: 0,
				headLine: 0,
			};
			files.push(cur);
			inHunk = false;
			oldPath = "";
		} else if (!cur || HUNK.test(line)) inHunk = openHunk(cur, line);
		else if (inHunk) addBodyLine(line, cur);
		else oldPath = headerPath(line, cur, oldPath);
	}
	return files;
}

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
	for (const key of splitPointer(pointer)) {
		at = step(at, key);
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

const splitText = (line: string) =>
	unanchored(line.replace(ANCHOR_HTML_COMMENTS, ""));

const statedText = (line: string) =>
	anchorIdsIn(line).length > 0
		? withoutTrailingComment(splitText(line))
		: splitText(line);

interface Landing {
	unaccounted: Set<string>;
}

interface AddedLine extends Carrier, Landing {
	where: string;
	tieKey: string;
	ownLine: boolean;
	splitText: string;
	hunk: number;
	unchanged: boolean;
	claimed: boolean;
}

interface Match {
	kind: "line" | "split" | "own-line";
	lost: string[];
}

interface OwnLine {
	heldBelow: ReadonlySet<string>;
	landings: readonly Landing[];
}

interface RemovedLine {
	where: string;
	removedText: string;
	key: string;
	splitText: string;
	added: AddedLine[];
	ids: string[];
	ownLine: OwnLine | null;
	match: Match | null;
}

type Score = (twin: ReadonlySet<string>, ids: readonly string[]) => number;

const shared = (twin: ReadonlySet<string>, ids: readonly string[]) =>
	ids.filter((id) => twin.has(id)).length;

const PASSES: readonly Score[] = [
	(t, ids) => (t.size === ids.length && shared(t, ids) === ids.length ? 0 : -1),
	(t, ids) => (shared(t, ids) === ids.length ? 1 / t.size : -1),
	shared,
];

function bestTwin(pool: readonly AddedLine[], line: RemovedLine, score: Score) {
	let best = -1;
	let top = -1;
	pool.forEach((t, i) => {
		const s = score(t.ids, line.ids);
		if (s > top) [best, top] = [i, s];
	});
	return best;
}

function runFrom(
	lines: readonly AddedLine[],
	start: number,
	want: string,
): AddedLine[] {
	let joined = "";
	const hunk = lines[start]?.hunk;
	for (let j = start; j < lines.length; j++) {
		const line = lines[j];
		if (
			!line ||
			line.claimed ||
			line.ownLine ||
			line.hunk !== hunk ||
			line.splitText === ""
		)
			break;
		joined = joined ? `${joined} ${line.splitText}` : line.splitText; // ruling:R8374-1
		if (j > start && joined === want) return lines.slice(start, j + 1); // ruling:R8374-1
		if (!want.startsWith(`${joined} `)) break;
	}
	return [];
}

function splitRun(lines: readonly AddedLine[], want: string): AddedLine[] {
	for (let i = 0; i < lines.length; i++) {
		const run = runFrom(lines, i, want);
		if (run.length > 0) return run;
	}
	return [];
}

function claimFor(
	c: Carrier,
	id: string,
	removedText: string,
	tie: Tie,
): boolean {
	const held = c.stoodFor.get(id) ?? { removedText, ties: new Set<Tie>() };
	if (held.removedText !== removedText || held.ties.has(tie)) return false;
	c.stoodFor.set(id, { removedText, ties: held.ties.add(tie) });
	return true;
}

function claim(line: AddedLine, { ids, removedText }: RemovedLine): void {
	line.claimed = true;
	for (const id of ids) {
		line.unaccounted.delete(id);
		claimFor(line, id, removedText, "line");
	}
}

function matchTwins(
	removed: readonly RemovedLine[],
	unclaimed: ReadonlyMap<string, AddedLine[]>,
): void {
	for (const score of PASSES)
		for (const r of removed) {
			const pool = unclaimed.get(r.key);
			if (r.match || !pool) continue;
			const at = bestTwin(pool, r, score);
			const [twin] = at < 0 ? [] : pool.splice(at, 1);
			if (!twin) continue;
			claim(twin, r);
			r.match = { kind: "line", lost: r.ids.filter((id) => !twin.ids.has(id)) };
		}
}

function splitMatch(r: RemovedLine): Match | null {
	const run = splitRun(r.added, r.splitText);
	if (run.length === 0) return null;
	for (const a of run) claim(a, r);
	const lost = r.ids.filter((id) => !run.some((a) => a.ids.has(id))); // ruling:R8374-1
	return { kind: "split", lost };
}

function ownLineMatch(
	{ ids, match }: RemovedLine,
	{ heldBelow, landings }: OwnLine,
): Match {
	const lost: string[] = [];
	for (const id of match?.lost ?? ids) {
		if (heldBelow.has(id)) continue;
		const landing = landings.find((l) => l.unaccounted.has(id));
		if (landing) landing.unaccounted.delete(id);
		else lost.push(id);
	}
	return { kind: "own-line", lost };
}

function newRowsOnKeptLines(
	read: Read,
	file: string,
	ties: Record<Side, readonly TieRow[]>,
): Landing[] {
	return ties.index.flatMap((r) => {
		if ("pointer" in r || r.path !== file) return [];
		if (countLine(read("head", file), r.text) === 0) return [];
		const before = ties.head.filter(
			(h) => "text" in h && h.path === file && h.text === r.text,
		);
		const held = new Set(before.flatMap((h) => h.ids));
		return [{ unaccounted: new Set(r.ids.filter((id) => !held.has(id))) }];
	});
}

function readOwnLine(
	read: Read,
	f: FileDiff,
	at: number,
	landings: readonly Landing[],
): OwnLine {
	const lines = read("head", f.file).split("\n");
	let below = at;
	while (below < lines.length && isBareComment(lines[below] ?? "")) below++;
	const text = lines[below] ?? "";
	const kept =
		!f.removed.some((r) => r.at === below + 1) ||
		f.added.some((a) => statedText(a) === statedText(text));
	return { heldBelow: lineIds(text), landings: kept ? landings : [] };
}

function brokenLines(
	files: readonly FileDiff[],
	read: Read,
	ties: Record<Side, readonly TieRow[]>,
): {
	broken: Broken[];
	splits: string[][];
	newOwnLines: { where: string; ids: string[] }[];
	added: AddedLine[];
} {
	const unclaimed = new Map<string, AddedLine[]>();
	const added = files.map((f) => {
		const removedTexts = new Set(
			f.removed.map((r) => statedText(r.text)).filter(Boolean),
		);
		return f.added.map((a, i) => {
			const k = unanchored(a);
			const line = {
				where: `${f.file}: \`${normalise(a)}\``,
				tieKey: `${f.file}\n${normalise(a)}`,
				ownLine: isOwnLineAnchor(a),
				ids: lineIds(a),
				unaccounted: lineIds(a),
				splitText: splitText(a),
				hunk: f.addedHunk[i] ?? 0,
				unchanged: removedTexts.has(statedText(a)),
				claimed: false,
				stoodFor: new Map(),
			};
			unclaimed.set(k, [...(unclaimed.get(k) ?? []), line]);
			return line;
		});
	});
	const removed: RemovedLine[] = files.flatMap((f, n) => {
		const lines = added[n] ?? [];
		const landings = [
			...lines.filter((a) => a.unchanged && !a.ownLine),
			...newRowsOnKeptLines(read, f.file, ties),
		];
		return f.removed
			.map(({ text, at }) => ({
				where: `${f.file}: \`${normalise(text)}\``,
				removedText: normalise(text),
				key: unanchored(text),
				splitText: splitText(text),
				added: lines,
				ids: [...lineIds(text)],
				ownLine: isOwnLineAnchor(text)
					? readOwnLine(read, f, at, landings)
					: null,
				match: null,
			}))
			.filter((r) => r.ids.length > 0);
	});
	matchTwins(removed, unclaimed);
	for (const r of removed) r.match ??= splitMatch(r);
	for (const r of removed) if (r.ownLine) r.match = ownLineMatch(r, r.ownLine);
	return {
		broken: removed.flatMap(
			({ where, removedText, ids, match, added: lines }) => {
				const gone = match?.lost ?? ids;
				if (gone.length === 0) return [];
				return [
					{
						where,
						removedText,
						ids: gone,
						kind: match?.kind ?? "line",
						carriers: lines.filter((a) => !a.claimed && !a.unchanged),
						noCarrierWhy:
							"no added line of its file, beyond unchanged lines and those another anchored line already accounts for, carries its anchor",
					},
				];
			},
		),
		splits: removed.flatMap(({ ids, match }) => {
			if (match?.kind !== "split") return [];
			const kept = ids.filter((id) => !match.lost.includes(id));
			return kept.length > 0 ? [kept] : [];
		}),
		newOwnLines: added
			.flat()
			.filter((a) => a.ownLine && a.unaccounted.size > 0)
			.map((a) => ({ where: a.where, ids: [...a.unaccounted] })),
		added: added.flat(),
	};
}

const malformed = (files: readonly FileDiff[]) =>
	files.flatMap((f) =>
		f.added.flatMap((a) =>
			anchorIdsIn(a)
				.filter((id) => !ID.test(id))
				.map((id) => ({ id, file: f.file })),
		),
	);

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
): {
	lost: Map<TieRow, string[]>;
	matched: Set<TieRow>;
	gained: TieRow[];
} {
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
	return {
		lost,
		matched,
		gained: slots.filter((s) => s.gained).map((s) => s.row),
	};
}

interface RowFaults {
	broken: Broken[];
	stale: TieRow[];
	left: TieRow[];
	staleBefore: TieRow[];
}

function buildStandIns(
	h: TieRow,
	reworded: readonly (Carrier & { path: string })[],
): Pick<Broken, "carriers" | "noCarrierWhy"> {
	if ("pointer" in h)
		return {
			carriers: [],
			noCarrierWhy: "a pointer row's value is what the ruling set",
		};
	return {
		carriers: reworded.filter((c) => c.path === h.path),
		noCarrierWhy: `no staged ${ANCHORS_REL} row at its path, beyond those another row or anchored line already accounts for, ties its id to a line this commit adds`,
	};
}

const hasSameIds = (a: TieRow, b: TieRow) =>
	a.ids.length === b.ids.length && a.ids.every((id) => b.ids.includes(id));

function brokenRows(
	read: Read,
	head: readonly TieRow[],
	staged: readonly TieRow[],
	added: readonly AddedLine[],
): RowFaults {
	const out: RowFaults = { broken: [], stale: [], left: [], staleBefore: [] };
	const { lost, matched, gained } = matchTies(read, head, staged);
	const lines = Map.groupBy(added, (a) => a.tieKey);
	const reworded = gained.flatMap((r) => {
		if ("pointer" in r || matched.has(r)) return [];
		const line = lines.get(`${r.path}\n${r.text}`)?.shift();
		return [
			{
				path: r.path,
				ids: new Set(r.ids),
				stoodFor: line?.stoodFor ?? new Map(),
			},
		];
	});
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
				removedText: "pointer" in h ? rowLabel(h) : h.text,
				ids,
				kind: "row",
				...buildStandIns(h, reworded),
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
	if (kind !== "row" && !ctx.addedIds.has(next))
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

function canStand(ctx: Context, id: string): boolean {
	const entry = byId(ctx.inputs.head, id);
	if (entry) return isGoalOnlyBinding(entry); // ruling:R8463-1
	return ctx.delegatedIds.has(id); // ruling:R8463-1
}

function claimCarrier(b: Broken, id: string): boolean {
	const tie = b.kind === "row" ? "row" : "line";
	return b.carriers.some(
		(c) => c.ids.has(id) && claimFor(c, id, b.removedText, tie),
	); // ruling:R8463-1
}

function standing(ctx: Context, id: string, b: Broken): Resolved | null {
	const { claims, malformed: bad } = ctx.stands;
	if (!claims.some((s) => s.id === id)) {
		const line = bad.find((v) => v.split(/[^\w-]+/).includes(id));
		if (line === undefined) return null;
		return {
			outcome: "refused",
			why: `\`Stands: ${line}\` does not read as the guide's Stands: line, one id a line and a reason after the dash`,
		};
	}
	if (canStand(ctx, id) && claimCarrier(b, id)) return { outcome: "stands" };
	const why = canStand(ctx, id)
		? b.noCarrierWhy
		: `${id} is neither a recommended pick in HEAD's ${REGISTER_REL} nor a delegated decision, so it binds fully, its line's wording included: to edit other words on that line, first commit a split, as the guide says`;
	return { outcome: "refused", why: `Stands: ${id} does not hold: ${why}` };
}

function resolve(ctx: Context, id: string, b: Broken): Resolved | null {
	const { inputs } = ctx;
	if (inputs.override.has(id)) return { outcome: "override" };
	const next = ctx.supersedes.get(id);
	if (next) {
		const why = supersessionWhy(ctx, id, next, b.kind);
		return why === null
			? { outcome: "superseded" }
			: {
					outcome: "refused",
					why: `Supersedes: ${id} -> ${next} does not hold: ${why}`,
				};
	}
	if (!ctx.known(id)) return { outcome: "refused", why: unresolved(id) };
	const stood = standing(ctx, id, b);
	if (stood?.outcome === "stands") return stood;
	const entry = byId(inputs.head, id);
	if (entry && isGoalOnlyBinding(entry) && isDeparted(inputs.message, id))
		return { outcome: "departed" };
	return stood ?? { outcome: "refused" };
}

function brokenWhat(b: Broken) {
	if (b.kind === "split")
		return "it was split into lines of unchanged text, none of which carries that anchor";
	if (b.kind === "own-line")
		return `the line below it changed, or no line of its file whose text is unchanged gains that anchor: move it to the end of the line that states its rule, or into an ${ANCHORS_REL} row tying that line, and leave the text of both lines for a later commit`;
	return b.kind === "line"
		? "it has no unchanged twin among the staged added lines: its value changed, its anchor dropped, or it was deleted"
		: "no staged row ties its ids to that unchanged line or value: the line or value changed, the row changed or was dropped, or the line left the row's path";
}

function judge(
	ctx: Context,
	b: Broken,
): { nonPasses: NonPass[]; refusal: string | null } {
	const byOutcome = new Map<RulingOutcome, string[]>();
	const whys: string[] = [];
	for (const id of b.ids) {
		const r = resolve(ctx, id, b);
		if (!r) continue;
		byOutcome.set(r.outcome, [...(byOutcome.get(r.outcome) ?? []), id]);
		if (r.why) whys.push(r.why);
	}
	const nonPasses = [...byOutcome].map(([outcome, ids]) => ({ ids, outcome }));
	const refused = byOutcome.get("refused");
	if (!refused) return { nonPasses, refusal: null };
	const what = brokenWhat(b);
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

function unmovedIds(added: string[], removed: string[]): string[] {
	const left = new Map<string, number>();
	for (const id of removed) left.set(id, (left.get(id) ?? 0) + 1);
	return added.filter((id) => {
		const n = left.get(id) ?? 0;
		left.set(id, n - 1);
		return n <= 0;
	});
}

export function anchorVerdict(inputs: AnchorInputs): AnchorVerdict {
	const read = memo(inputs.read);
	const files = parseStagedDiff(inputs.diff).filter(
		(f) => ![...CORE_DOCS, ...(inputs.coreCopies ?? [])].includes(f.file),
	);
	const bad = malformed(files);
	const head = parseTies(read("head", ANCHORS_REL)).rows;
	const staged = parseTies(read("index", ANCHORS_REL));
	const lines = brokenLines(files, read, { head, index: staged.rows });
	const rows = brokenRows(read, head, staged.rows, lines.added); // ruling:R8211-1
	const ledger = {
		head: parseDelegated(read("head", DELEGATED_REL)).rows,
		staged: parseDelegated(read("index", DELEGATED_REL)),
	};
	const stagedIds = new Set([
		...inputs.staged.entries.map((e) => e.id),
		...ledger.staged.rows.map((r) => r.id),
	]);
	const delegatedIds = new Set(
		[...ledger.head, ...ledger.staged.rows].map((r) => r.id),
	);
	const knownIds = new Set([
		...stagedIds,
		...inputs.head.entries.map((e) => e.id),
		...delegatedIds,
	]);
	const headRowIds = new Set(head.flatMap((r) => r.ids));
	const unknownAdded = [
		...new Set([
			...unmovedIds(
				files.flatMap((f) => f.added.flatMap((a) => [...lineIds(a)])),
				files.flatMap((f) => f.removed.flatMap((r) => [...lineIds(r.text)])),
			),
			...staged.rows.flatMap((r) => r.ids).filter((id) => !headRowIds.has(id)),
		]),
	].filter((id) => !stagedIds.has(id) && !inputs.override.has(id));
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
	const newOwnLines = lines.newOwnLines.filter(({ ids }) =>
		ids.some((id) => !inputs.override.has(id)),
	);
	refusals.push(
		...newOwnLines.map(
			({ where }) =>
				`${where} is a new anchor on a line of its own, which guards nothing: put it at the end of the line that states its rule, or, where that line cannot take a trailing comment, tie the line in an ${ANCHORS_REL} row`,
		),
	);
	const badIds = [
		...newOwnLines.flatMap((l) => l.ids),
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
		stands: parseStands(inputs.message),
		ledger: ledger.staged.rows,
		delegatedIds,
		known: (id) => knownIds.has(id),
	};
	nonPasses.push(
		...lines.splits.map((ids) => ({ ids, outcome: "split" as const })),
	);
	let checked = lines.splits.length;
	for (const b of [...lines.broken, ...rows.broken]) {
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
