import { escapeRe } from "./regex-group.mts";
import { anchorFor, anchorIdsIn } from "./ruling-anchor-token.mts";
import type { NonPass, RulingOutcome } from "./ruling-check-log.mts";
import { byId, type Entry, type Register } from "./rulings.mts";
import { ID, ID_FORM, ID_SOURCE, REGISTER_REL } from "./rulings-paths.mts";

export type Side = "head" | "index";

export interface AnchorInputs {
	diff: string;
	message: string;
	head: Register;
	staged: Register;
	ledgerIds: ReadonlySet<string>;
	override: ReadonlySet<string>;
	readJson: (side: Side, file: string) => unknown;
}

export interface AnchorVerdict {
	refusals: string[];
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
	isLine: boolean;
}

interface Resolved {
	outcome: RulingOutcome;
	why?: string;
}

interface Context {
	inputs: AnchorInputs;
	supersedes: ReadonlyMap<string, string>;
	addedIds: ReadonlySet<string>;
}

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

export function parseStagedDiff(diff: string): FileDiff[] {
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

const DASH = "(?:—|–|--?)";

const isDeparted = (message: string, id: string) =>
	new RegExp(
		String.raw`(?<![\w-])${escapeRe(id)}\s+departed\s+from\s+its\s+means\s+${DASH}\s+\w+:\s*\S`,
	).test(message);

const live = (reg: Register) =>
	reg.entries.filter((e) => e.status === "in-force");

const JSON_POINTER = /^(.+\.json)#(\/.*)$/i;

function jsonGoverns(e: Entry): { file: string; pointer: string }[] {
	return e.governs.flatMap((g) => {
		const m = JSON_POINTER.exec(g);
		return m?.[1] && m[2] !== undefined ? [{ file: m[1], pointer: m[2] }] : [];
	});
}

const MISSING = Symbol("missing");
const ARRAY_INDEX = /^(0|[1-9]\d*)$/;

function step(at: unknown, key: string): unknown {
	if (Array.isArray(at) && ARRAY_INDEX.test(key)) return at[Number(key)];
	if (at !== null && typeof at === "object" && Object.hasOwn(at, key))
		return (at as Record<string, unknown>)[key];
	return undefined;
}

export function valueAt(doc: unknown, pointer: string): unknown {
	let at: unknown = doc;
	for (const raw of pointer.split("/").slice(1)) {
		at = step(at, raw.replace(/~1/g, "/").replace(/~0/g, "~"));
		if (at === undefined) return MISSING;
	}
	return at;
}

function canonical(v: unknown): string {
	if (v === MISSING) return "<missing>";
	if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
	if (v !== null && typeof v === "object")
		return `{${Object.keys(v)
			.sort()
			.map(
				(k) =>
					`${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`,
			)
			.join(",")}}`;
	return JSON.stringify(v) ?? "undefined";
}

function brokenLines(files: readonly FileDiff[]): Broken[] {
	const twins = new Map<string, number>();
	for (const a of files.flatMap((f) => f.added)) {
		const k = normalise(a);
		twins.set(k, (twins.get(k) ?? 0) + 1);
	}
	const out: Broken[] = [];
	for (const f of files)
		for (const r of f.removed) {
			const ids = anchorIdsIn(r).filter((id) => ID.test(id));
			if (ids.length === 0) continue;
			const k = normalise(r);
			const left = twins.get(k) ?? 0;
			if (left > 0) twins.set(k, left - 1);
			else out.push({ where: `${f.file}: \`${k}\``, ids, isLine: true });
		}
	return out;
}

const malformed = (files: readonly FileDiff[]) =>
	files.flatMap((f) =>
		f.added.flatMap((a) =>
			anchorIdsIn(a)
				.filter((id) => !ID.test(id))
				.map((id) => ({ id, file: f.file })),
		),
	);

function brokenPointers(inputs: AnchorInputs): Broken[] {
	const out: Broken[] = [];
	for (const e of live(inputs.head)) {
		const was = jsonGoverns(e);
		if (was.length === 0) continue;
		const moved = byId(inputs.staged, e.id);
		const now = moved ? jsonGoverns(moved) : [];
		was.forEach((w, i) => {
			const n = now[i];
			const before = canonical(
				valueAt(inputs.readJson("head", w.file), w.pointer),
			);
			const after = n
				? canonical(valueAt(inputs.readJson("index", n.file), n.pointer))
				: "<no pointer>";
			if (before === after) return;
			const dropped = n
				? ""
				: ` (${REGISTER_REL} no longer names it under ${e.id})`;
			out.push({
				where: `${w.file}#${w.pointer}${dropped}`,
				ids: [e.id],
				isLine: false,
			});
		});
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
	return succ?.status === "in-force" && succ.supersedes?.includes(old)
		? null
		: `the staged ${REGISTER_REL} holds no in-force ${next} naming ${old} in supersedes`;
}

function supersessionWhy(
	ctx: Context,
	old: string,
	next: string,
	isLine: boolean,
): string | null {
	if (isLine && !ctx.addedIds.has(next))
		return `no staged added line carries ${anchorFor(next)}`;
	if (byId(ctx.inputs.head, old))
		return registerSupersessionWhy(ctx.inputs, old, next);
	if (ctx.inputs.ledgerIds.has(next)) return null;
	const reversal = byId(ctx.inputs.staged, next);
	return reversal?.status === "in-force" && reversal.supersedes?.includes(old)
		? null
		: `${old} is a delegated decision's id, and neither the delegated-decision ledger nor the staged ${REGISTER_REL} holds a ${next} naming it`;
}

function resolve(ctx: Context, id: string, isLine: boolean): Resolved {
	const { inputs } = ctx;
	if (inputs.override.has(id)) return { outcome: "override" };
	const next = ctx.supersedes.get(id);
	if (next) {
		const why = supersessionWhy(ctx, id, next, isLine);
		return why === null
			? { outcome: "superseded" }
			: {
					outcome: "refused",
					why: `Supersedes: ${id} -> ${next} does not hold: ${why}`,
				};
	}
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
		const r = resolve(ctx, id, b.isLine);
		byOutcome.set(r.outcome, [...(byOutcome.get(r.outcome) ?? []), id]);
		if (r.why) whys.push(r.why);
	}
	const nonPasses = [...byOutcome].map(([outcome, ids]) => ({ ids, outcome }));
	const refused = byOutcome.get("refused");
	if (!refused) return { nonPasses, refusal: null };
	const what = b.isLine
		? "it has no unchanged twin among the staged added lines: its value changed, its anchor dropped, or it was deleted"
		: "its value changed";
	const extra = whys.length > 0 ? `; ${whys.join("; ")}` : "";
	return {
		nonPasses,
		refusal: `${b.where} — governed by ${refused.join(", ")}, ${what}${extra}`,
	};
}

export function anchorVerdict(inputs: AnchorInputs): AnchorVerdict {
	const files = parseStagedDiff(inputs.diff);
	const bad = malformed(files);
	const refusals = bad.map(
		({ id, file }) =>
			`${file}: \`ruling:${id}\` is not an anchor; an anchor is ruling:${ID_FORM}`,
	);
	const nonPasses: NonPass[] =
		bad.length > 0 ? [{ ids: bad.map((b) => b.id), outcome: "refused" }] : [];
	const ctx: Context = {
		inputs,
		supersedes: supersessions(inputs.message),
		addedIds: new Set(files.flatMap((f) => f.added.flatMap(anchorIdsIn))),
	};
	const broken = [...brokenLines(files), ...brokenPointers(inputs)];
	for (const b of broken) {
		const judged = judge(ctx, b);
		nonPasses.push(...judged.nonPasses);
		if (judged.refusal) refusals.push(judged.refusal);
	}
	return { refusals, nonPasses, checked: broken.length };
}
