import path from "node:path";
import { writeFileAtomic } from "./atomic-write.js";
import { canonicalJson } from "./canonical-json.js";
import { orFallback } from "./caught.js";
import { readText } from "./file-read.js";
import { isObject } from "./json-shape.mts";
import { parseJsonl } from "./jsonl.js";
import { parseRegister } from "./rulings.mts";
import { KEYS_REL, REGISTER_REL } from "./rulings-paths.mts";

type Fields = Record<string, unknown>;

const CONFLICT = Symbol("conflict");
type Merged<T> = T | typeof CONFLICT;

const same = (a: unknown, b: unknown) =>
	canonicalJson(a, true) === canonicalJson(b, true);

function pick<T>(base: T, ours: T, theirs: T): Merged<T> {
	if (same(ours, theirs)) return ours;
	if (same(base, ours)) return theirs;
	if (same(base, theirs)) return ours;
	return CONFLICT;
}

function mergeFields(
	base: Fields,
	ours: Fields,
	theirs: Fields,
): Merged<Fields> {
	const out: Fields = {};
	for (const k of new Set([...Object.keys(ours), ...Object.keys(theirs)])) {
		const v = pick(base[k], ours[k], theirs[k]);
		if (v === CONFLICT) return CONFLICT;
		if (v !== undefined) out[k] = v;
	}
	return out;
}

function mergeRow(
	base: Fields | undefined,
	ours: Fields | undefined,
	theirs: Fields | undefined,
): Merged<Fields | undefined> {
	const whole = pick(base, ours, theirs);
	if (whole !== CONFLICT) return whole;
	if (!base || !ours || !theirs) return CONFLICT;
	return mergeFields(base, ours, theirs);
}

interface Side {
	rows: Fields[];
	byId: Map<string, Fields>;
	watermark: Fields | undefined;
}

function parseSide(text: string): Side | null {
	const read = parseJsonl(text);
	if (read.bad.length > 0) return null;
	const side: Side = { rows: [], byId: new Map(), watermark: undefined };
	for (const { row } of read.entries) {
		side.rows.push(row);
		if ("watermark" in row) side.watermark = row;
		else if (typeof row.id !== "string" || side.byId.has(row.id)) return null;
		else side.byId.set(row.id, row);
	}
	return side;
}

const idOf = (row: Fields) => (typeof row.id === "string" ? row.id : null);

export function mergeRegisterText(
	base: string,
	trunk: string,
	branch: string,
): string | null {
	const [b, t, o] = [parseSide(base), parseSide(trunk), parseSide(branch)];
	if (!b || !t || !o) return null;
	const merged = new Map<string, Fields | undefined>();
	for (const id of new Set([
		...t.byId.keys(),
		...o.byId.keys(),
		...b.byId.keys(),
	])) {
		const row = mergeRow(b.byId.get(id), t.byId.get(id), o.byId.get(id));
		if (row === CONFLICT) return null;
		merged.set(id, row);
	}
	const mark = mergeRow(b.watermark, t.watermark, o.watermark);
	if (mark === CONFLICT) return null;
	const rows = [
		...t.rows.flatMap((r) => {
			const id = idOf(r);
			const row = id === null ? r : merged.get(id);
			return row ? [row] : [];
		}),
		...o.rows.flatMap((r) => {
			const id = idOf(r);
			const row = id === null || t.byId.has(id) ? undefined : merged.get(id);
			return row ? [row] : [];
		}),
		...(mark && !same(mark, t.watermark) ? [mark] : []),
	];
	return `${rows.map((r) => JSON.stringify(r)).join("\n")}\n`;
}

function parseKeyMap(text: string): Fields | null {
	if (!text.trim()) return {};
	const value: unknown = orFallback((): unknown => JSON.parse(text), null);
	return isObject(value) ? value : null;
}

export function mergeKeysText(
	base: string,
	trunk: string,
	branch: string,
): string | null {
	const [b, t, o] = [
		parseKeyMap(base),
		parseKeyMap(trunk),
		parseKeyMap(branch),
	];
	if (!b || !t || !o) return null;
	const merged = mergeFields(b, t, o);
	return merged === CONFLICT ? null : `${JSON.stringify(merged, null, "\t")}\n`;
}

const MERGERS: Record<string, typeof mergeKeysText> = {
	[REGISTER_REL]: mergeRegisterText,
	[KEYS_REL]: mergeKeysText,
};

export type Trunk = "ours" | "theirs";

export interface MergingTree {
	root: string;
	git: (args: string[]) => string;
}

function readStage(tree: MergingTree, file: string, n: string): string {
	const present = tree
		.git(["ls-files", "-u", "--", file])
		.split("\n")
		.some((l) => l.split(/\s+/)[2] === n);
	return present ? tree.git(["show", `:${n}:${file}`]) : "";
}

function readWorking(tree: MergingTree, rel: string): string {
	const r = readText(path.join(tree.root, rel));
	return r.state === "read" ? r.data : "";
}

export function settleRulingsConflicts(
	tree: MergingTree,
	conflicted: readonly string[],
	trunk: Trunk,
): string[] {
	const [trunkStage, branchStage] = trunk === "ours" ? ["2", "3"] : ["3", "2"];
	const rest = conflicted.filter((f) => !(f in MERGERS));
	const settled = new Map<string, string>();
	for (const file of conflicted.filter((f) => f in MERGERS)) {
		const text = MERGERS[file]?.(
			readStage(tree, file, "1"),
			readStage(tree, file, trunkStage),
			readStage(tree, file, branchStage),
		);
		if (!text) return [...conflicted];
		settled.set(file, text);
	}
	if (settled.size === 0) return rest;
	const merged = (rel: string) => settled.get(rel) ?? readWorking(tree, rel);
	if (parseRegister(merged(REGISTER_REL), merged(KEYS_REL)).faults.length > 0)
		return [...conflicted];
	for (const [file, text] of settled)
		writeFileAtomic(path.join(tree.root, file), text);
	tree.git(["add", "--", ...settled.keys()]);
	return rest;
}
