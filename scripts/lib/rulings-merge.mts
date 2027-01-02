import path from "node:path";
import { writeFileAtomic } from "./atomic-write.js";
import { canonicalJson } from "./canonical-json.js";
import { caught, orFallback } from "./caught.js";
import { dataOrThrow, readText } from "./file-read.js";
import { isObject, isStrings } from "./json-shape.mts";
import { parseJsonl } from "./jsonl.js";
import { parseRegister } from "./rulings.mts";
import { union } from "./rulings-cut.mts";
import {
	DELEGATED_REL,
	KEYS_REL,
	PAID_REL,
	REGISTER_REL,
	RETIRED_REL,
} from "./rulings-paths.mts";
import { mergeRetiredText } from "./rulings-retired.mts";
import { writeFd } from "./write-fd.js";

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

function withoutSupersedes(row: Fields): Fields {
	const { supersedes: _, ...rest } = row;
	return rest;
}

const hasOnlyAddedIds = (base: Fields, row: Fields) =>
	same(withoutSupersedes(base), withoutSupersedes(row));

const without = (from: readonly string[], these: readonly string[]) =>
	from.filter((p) => !these.includes(p));

function mergeList(
	base: unknown,
	ours: unknown,
	theirs: unknown,
): Merged<unknown> {
	const picked = pick(base, ours, theirs);
	if (picked !== CONFLICT) return picked;
	if (!isStrings(base) || !isStrings(ours) || !isStrings(theirs))
		return CONFLICT;
	const [oursLeft, theirsLeft] = [without(base, ours), without(base, theirs)];
	const [oursNew, theirsNew] = [without(ours, base), without(theirs, base)];
	const isMovedApart =
		oursLeft.some((p) => theirsLeft.includes(p)) &&
		without(oursNew, theirsNew).length > 0 &&
		without(theirsNew, oursNew).length > 0;
	const kept = without(
		[...new Set([...ours, ...theirs])],
		[...oursLeft, ...theirsLeft],
	);
	return isMovedApart || kept.length === 0 ? CONFLICT : kept; // ruling:R8582-2 ruling:R8589-1
}

function mergeRow(
	base: Fields | undefined,
	ours: Fields | undefined,
	theirs: Fields | undefined,
): Merged<Fields | undefined> {
	const whole = pick(base, ours, theirs);
	if (whole !== CONFLICT) return whole;
	const kept = ours ?? theirs;
	if (!base || !kept) return CONFLICT;
	if (!ours || !theirs)
		return hasOnlyAddedIds(base, kept) ? undefined : CONFLICT;
	const supersedes = union(ours.supersedes, theirs.supersedes);
	const governs = mergeList(base.governs, ours.governs, theirs.governs);
	const keys = mergeList(base.keys, ours.keys, theirs.keys);
	if (governs === CONFLICT || keys === CONFLICT) return CONFLICT;
	const merged = {
		...(supersedes.length > 0 ? { supersedes } : {}),
		...(governs === undefined ? {} : { governs }),
		...(keys === undefined ? {} : { keys }),
	};
	return mergeFields(base, { ...ours, ...merged }, { ...theirs, ...merged });
}

interface Side {
	rows: Fields[];
	byId: Map<string, Fields>;
	watermark: Fields | undefined;
}

function parseRows(text: string): Fields[] | null {
	const read = parseJsonl(text);
	return read.bad.length > 0 ? null : read.rows;
}

const serialiseRows = (rows: readonly Fields[]) =>
	`${rows.map((r) => JSON.stringify(r)).join("\n")}\n`;

function parseSide(text: string): Side | null {
	const rows = parseRows(text);
	if (!rows) return null;
	const side: Side = { rows: [], byId: new Map(), watermark: undefined };
	for (const row of rows) {
		side.rows.push(row);
		if ("watermark" in row) side.watermark = row;
		else if (typeof row.id !== "string" || side.byId.has(row.id)) return null;
		else side.byId.set(row.id, row);
	}
	return side;
}

const idOf = (row: Fields) => (typeof row.id === "string" ? row.id : null);

function mergeRegisterText(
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
	return serialiseRows(rows);
}

function parseKeyMap(text: string): Fields | null {
	if (!text.trim()) return {};
	const value: unknown = orFallback((): unknown => JSON.parse(text), null);
	return isObject(value) ? value : null;
}

function mergeKeysText(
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

function countRows(rows: readonly Fields[]): Map<string, number> {
	const counts = new Map<string, number>();
	for (const row of rows) {
		const key = canonicalJson(row, true);
		counts.set(key, (counts.get(key) ?? 0) + 1);
	}
	return counts;
}

function mergeAppendedText(
	base: string,
	trunk: string,
	branch: string,
): string | null {
	const [b, t, o] = [parseRows(base), parseRows(trunk), parseRows(branch)];
	if (!b || !t || !o) return null;
	const inTrunk = countRows(t);
	const inBranch = countRows(o);
	for (const [key, n] of countRows(b))
		if ((inTrunk.get(key) ?? 0) < n || (inBranch.get(key) ?? 0) < n)
			return null;
	const unmatched = new Map(inTrunk);
	const appended: Fields[] = [];
	for (const row of o) {
		const key = canonicalJson(row, true);
		const left = unmatched.get(key) ?? 0;
		if (left > 0) unmatched.set(key, left - 1);
		else appended.push(row);
	}
	return serialiseRows([...t, ...appended]);
}

type Merger = (base: string, trunk: string, branch: string) => string | null;

const MERGERS = new Map<string, Merger>([
	[REGISTER_REL, mergeRegisterText],
	[KEYS_REL, mergeKeysText],
	[PAID_REL, mergeAppendedText],
	[DELEGATED_REL, mergeAppendedText],
	[RETIRED_REL, mergeRetiredText],
]);

type Trunk = "ours" | "theirs";

interface MergingTree {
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

const readAt = (tree: MergingTree, rev: string, file: string): string =>
	tree.git(["ls-tree", rev, "--", file]).trim()
		? tree.git(["show", `${rev}:${file}`]).trimEnd()
		: "";

function readMergeBases(
	tree: MergingTree,
	one: string,
	others: readonly string[],
): string[] {
	try {
		return tree
			.git(["merge-base", "--all", one, ...others])
			.split("\n")
			.filter(Boolean);
	} catch (err) {
		if (caught(err).status === 1) return [];
		throw err;
	}
}

interface Ledger {
	file: string;
	merge: Merger;
}

// workflow-core#8552
function foldBases(
	tree: MergingTree,
	ledger: Ledger,
	bases: readonly string[],
): string | null {
	const folded: string[] = [];
	let text = "";
	for (const next of [...bases].reverse()) {
		const theirs = readAt(tree, next, ledger.file);
		if (folded.length === 0) text = theirs;
		else if (theirs !== text) {
			const base = foldBases(tree, ledger, readMergeBases(tree, next, folded));
			if (base === null) return null;
			const picked = pick(base, text, theirs);
			const merged =
				picked === CONFLICT ? ledger.merge(base, text, theirs) : picked;
			if (merged === null) return null;
			text = merged.trimEnd();
		}
		folded.push(next);
	}
	return text;
}

function readBase(tree: MergingTree, ledger: Ledger): string {
	const bases = readMergeBases(tree, "HEAD", ["MERGE_HEAD"]);
	const folded = bases.length > 1 ? foldBases(tree, ledger, bases) : null;
	return folded ?? readStage(tree, ledger.file, "1");
}

function readWorking(tree: MergingTree, rel: string): string {
	return dataOrThrow(readText(path.join(tree.root, rel))) ?? "";
}

function dropRepeatedLines(text: string): string {
	const seen = new Set<string>();
	return text
		.split("\n")
		.filter((line) => {
			if (!line.trim()) return true;
			const isFirst = !seen.has(line);
			seen.add(line);
			return isFirst;
		})
		.join("\n");
}

// workflow-core#8663
export function collapseDoubledDecisions(tree: MergingTree): void {
	const text = readWorking(tree, DELEGATED_REL);
	const once = dropRepeatedLines(text);
	if (once === text) return;
	if (tree.git(["ls-files", "-u", "--", DELEGATED_REL]).trim()) return;
	writeFileAtomic(path.join(tree.root, DELEGATED_REL), once);
	tree.git(["add", "--", DELEGATED_REL]);
}

export function settleRulingsConflicts(
	tree: MergingTree,
	conflicted: readonly string[],
	trunk: Trunk,
): string[] {
	const [trunkStage, branchStage] = trunk === "ours" ? ["2", "3"] : ["3", "2"];
	const rest: string[] = [];
	const settled = new Map<string, string>();
	for (const file of conflicted) {
		const merge = MERGERS.get(file);
		if (!merge) {
			rest.push(file);
			continue;
		}
		const base = readBase(tree, { file, merge });
		const text = merge(
			base,
			readStage(tree, file, trunkStage),
			readStage(tree, file, branchStage),
		);
		if (!text) {
			const stopped =
				merge(base, base, base) === null
					? "its merge bases do not fold into one"
					: "a row or key changed both ways";
			writeFd(2, `${file}: ${stopped}, so it is left for a hand merge\n`);
			return [...conflicted];
		}
		settled.set(file, text);
	}
	if (settled.size === 0) return rest;
	const merged = (rel: string) => settled.get(rel) ?? readWorking(tree, rel);
	const { faults } = parseRegister(merged(REGISTER_REL), merged(KEYS_REL));
	if (faults.length > 0) {
		writeFd(
			2,
			`the rows merged, but the register they make is malformed, so it is left for a hand merge:\n${faults.map((f) => `  ${f}`).join("\n")}\n`,
		);
		return [...conflicted];
	}
	for (const [file, text] of settled)
		writeFileAtomic(path.join(tree.root, file), text);
	tree.git(["add", "--", ...settled.keys()]);
	return rest;
}
